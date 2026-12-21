package server

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"office/backend/internal/gravitas"
	"office/backend/internal/store"
	"office/backend/internal/storecatalog"
	"strings"
)

type federatedSessionKey struct{}

func (s *Server) federationError(w http.ResponseWriter, err error) {
	if errors.Is(err, gravitas.ErrUnavailable) {
		fail(w, 503, gravitas.ErrUnavailable)
		return
	}
	s.Federation.ClearSession(w)
	fail(w, 401, errors.New("Sign in with Gravitas"))
}

func (s *Server) validateLiveSession(ctx context.Context) error {
	if a, _ := ctx.Value(principalKey{}).(store.Principal); s.Federation == nil || a.Link != "" {
		return nil
	}
	bound, ok := ctx.Value(federatedSessionKey{}).(gravitas.AppSession)
	if !ok {
		return gravitas.ErrLoginRequired
	}
	return s.Federation.Revalidate(ctx, bound)
}

// The hosted app uses IAM; the local desktop server keeps its loopback mode.
func (s *Server) federated(next http.Handler) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /auth/gravitas/config", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		respond(w, 200, map[string]any{"enabled": s.Federation != nil, "autoSignIn": s.Federation != nil && gravitas.HasSharedSignInHint(r), "defaultDomain": defaultDomain(s.Federation)})
	})
	if s.Federation != nil {
		c := s.Federation
		mux.HandleFunc("GET /auth/gravitas/start", func(w http.ResponseWriter, r *http.Request) {
			if err := c.Start(w, r, false); err != nil {
				if errors.Is(err, gravitas.ErrInvalidUsername) {
					fail(w, 400, err)
					return
				}
				fail(w, 503, errors.New("Gravitas sign-in is temporarily unavailable; please try again"))
			}
		})
		mux.HandleFunc("GET /auth/gravitas/register", func(w http.ResponseWriter, r *http.Request) {
			if err := c.Start(w, r, true); err != nil {
				if errors.Is(err, gravitas.ErrInvalidUsername) {
					fail(w, 400, err)
					return
				}
				fail(w, 503, errors.New("Gravitas sign-in is temporarily unavailable; please try again"))
			}
		})
		mux.HandleFunc("GET /auth/gravitas/callback", func(w http.ResponseWriter, r *http.Request) {
			identity, back, err := c.Callback(w, r)
			if err != nil {
				// A stale shared sign-in hint must not strand a public visitor
				// on the login page. The resume key is local to the original tab.
				if errors.Is(err, gravitas.ErrLoginRequired) {
					backURL, parseErr := url.Parse(gravitas.SafeNext(back))
					if parseErr == nil && backURL.Path == "/" {
						fragment, _ := url.ParseQuery(backURL.Fragment)
						if fragment.Get("resume") != "" {
							http.Redirect(w, r, "/?auto=off#"+backURL.EscapedFragment(), http.StatusSeeOther)
							return
						}
					}
					http.Redirect(w, r, "/login?auto=off&next="+url.QueryEscape(gravitas.SafeNext(back)), http.StatusSeeOther)
					return
				}
				if errors.Is(err, gravitas.ErrConsentRequired) {
					http.Redirect(w, r, "/auth/gravitas/start?next="+url.QueryEscape(gravitas.SafeNext(back)), http.StatusSeeOther)
					return
				}
				fail(w, 400, errors.New("Sign-in could not be completed; start again from the Office login page"))
				return
			}
			if identity.UserID == "" {
				fail(w, 400, errors.New("Office needs your verified Gravitas username for sharing. Sign in again and approve username access."))
				return
			}
			if err = c.SetSession(w, identity); err != nil {
				fail(w, 500, errors.New("Unable to create Office session"))
				return
			}
			storecatalog.Register(r.Context(), identity.Issuer, identity.CheckToken)
			http.Redirect(w, r, gravitas.SafeNext(back), http.StatusSeeOther)
		})
		mux.HandleFunc("GET /auth/gravitas/session", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "no-store")
			identity, err := c.Session(r)
			if err != nil {
				s.federationError(w, err)
				return
			}
			// Pre-sharing sessions did not request profile.username. Renew those
			// sessions before looking up a reserved Home or invitations.
			if identity.UserID == "" {
				s.federationError(w, gravitas.ErrLoginRequired)
				return
			}
			if identity.Picture != "" {
				identity.Picture = "/auth/gravitas/picture"
			}
			respond(w, 200, map[string]any{"user": identity})
		})
		mux.HandleFunc("GET /auth/gravitas/picture", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "no-store")
			identity, err := c.Session(r)
			if err != nil {
				s.federationError(w, err)
				return
			}
			data, kind, err := c.Picture(r.Context(), identity)
			if err != nil {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", kind)
			w.Header().Set("X-Content-Type-Options", "nosniff")
			_, _ = w.Write(data)
		})
		mux.HandleFunc("POST /auth/gravitas/logout", func(w http.ResponseWriter, r *http.Request) {
			if !c.ValidMutation(r) {
				fail(w, 403, errors.New("request verification required"))
				return
			}
			if s.Push != nil {
				if cookie, err := r.Cookie(gravitas.SessionCookie); err == nil {
					_ = s.Push.Revoke(cookie.Value)
				}
			}
			c.ClearSession(w)
			respond(w, 200, map[string]bool{"ok": true})
		})
	}
	mux.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s.Federation == nil {
			r = asPrincipal(r, store.Principal{Local: true})
		} else if strings.HasPrefix(r.URL.Path, "/api/") && r.URL.Path != "/api/health" && r.URL.Path != "/api/readyz" && r.URL.Path != "/api/session-readyz" {
			w.Header().Set("Cache-Control", "no-store")
			if token := publicCredential(r); token != "" {
				if len(token) != 48 || !store.ValidID(token) || (r.Method != http.MethodGet && !s.Federation.ValidMutation(r)) {
					fail(w, 403, store.ErrForbidden)
					return
				}
				// Another tab may have signed in since the guest view mounted.
				// Reload into the account flow before opening the link. Never
				// return someone's private Home to an anonymous workspace.
				if _, err := r.Cookie(gravitas.SessionCookie); err == nil {
					identity, err := s.Federation.Session(r)
					if errors.Is(err, gravitas.ErrUnavailable) {
						s.federationError(w, err)
						return
					}
					if err == nil && identity.UserID != "" {
						fail(w, 409, errors.New("account changed"))
						return
					}
				}
				next.ServeHTTP(w, asPrincipal(r, store.Principal{Link: token}))
				return
			}
			bound, err := s.Federation.AppSession(r, gravitas.SessionCookie)
			if err != nil {
				s.federationError(w, err)
				return
			}
			if bound.Authorization.UserID == "" {
				s.federationError(w, gravitas.ErrLoginRequired)
				return
			}
			ctx, cancel := context.WithDeadline(r.Context(), bound.ExpiresAt)
			defer cancel()
			ctx = context.WithValue(ctx, federatedSessionKey{}, bound)
			r = asPrincipal(r.WithContext(ctx), s.account(bound))
			if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Method != http.MethodOptions && !s.Federation.ValidMutation(r) {
				fail(w, 403, errors.New("request verification required"))
				return
			}
			// A different tab may have switched the browser cookie. Never apply
			// stale actions or cache the new Home under the previous account.
			if expected := r.Header.Get("X-Office-Account"); expected != "" {
				id, err := url.PathUnescape(expected)
				if err != nil || id != principal(r).ID {
					fail(w, 409, errors.New("account changed"))
					return
				}
			}
			if err := s.Store.SignIn(principal(r)); err != nil {
				fail(w, 500, errors.New("could not load your home"))
				return
			}
		}
		next.ServeHTTP(w, r)
	}))
	return mux
}

func defaultDomain(c *gravitas.Client) string {
	if c == nil {
		return ""
	}
	return c.DefaultDomain()
}
