package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/gorilla/websocket"
	"office/backend/internal/gravitas"
	"office/backend/internal/store"
)

type principalKey struct{}

func principal(r *http.Request) store.Principal {
	a, _ := r.Context().Value(principalKey{}).(store.Principal)
	return a
}

func (s *Server) account(bound gravitas.AppSession) store.Principal {
	auth := bound.Authorization
	a := store.Principal{ID: auth.Issuer + "|" + auth.Subject}
	// Derive the handle from the verified issuer, never a self-reported domain.
	client, handle, err := s.Federation.ResolveLogin(auth.UserID, false)
	if err == nil && client.Issuer == auth.Issuer && handle == auth.UserID {
		a.Handle = handle
	}
	return a
}

func asPrincipal(r *http.Request, a store.Principal) *http.Request {
	return r.WithContext(context.WithValue(r.Context(), principalKey{}, a))
}

// The browser keeps public credentials in the URL fragment. Don't send them
// in request paths, query strings, referrers, or ambient credentials.
const linkProtocol = "office.link."

func publicCredential(r *http.Request) string {
	if r.URL.Path == "/api/workspace" || r.URL.Path == "/api/documents" || r.URL.Path == "/api/folders" {
		return r.Header.Get("X-Office-Link")
	}
	if strings.HasPrefix(r.URL.Path, "/api/documents/") && strings.HasSuffix(r.URL.Path, "/ws") {
		for _, p := range websocket.Subprotocols(r) {
			if strings.HasPrefix(p, linkProtocol) {
				return strings.TrimPrefix(p, linkProtocol)
			}
		}
	}
	return ""
}
func decodeAccess(w http.ResponseWriter, r *http.Request, v any) bool {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	d.DisallowUnknownFields()
	if d.Decode(v) != nil || d.Decode(&struct{}{}) != io.EOF {
		fail(w, 400, errors.New("invalid sharing request"))
		return false
	}
	return true
}
func (s *Server) sharingRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/workspace", func(w http.ResponseWriter, r *http.Request) {
		view, err := s.Store.View(principal(r))
		result(w, view, err)
	})
	if s.Federation == nil {
		return
	}
	mux.HandleFunc("POST /api/links/open", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Token      string `json:"token"`
			DocumentID string `json:"documentId"`
		}
		if !decodeAccess(w, r, &body) {
			return
		}
		err := s.Store.Visit(principal(r), body.Token, body.DocumentID)
		result(w, map[string]bool{"ok": err == nil}, err)
	})
	mux.HandleFunc("GET /api/sharing/{id}", func(w http.ResponseWriter, r *http.Request) {
		v, err := s.Store.Sharing(principal(r), r.PathValue("id"))
		result(w, v, err)
	})
	mux.HandleFunc("PATCH /api/sharing/{id}", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Person *string     `json:"person"`
			Role   *store.Role `json:"role"`
			Public bool        `json:"public"`
		}
		if !decodeAccess(w, r, &body) {
			return
		}
		if body.Role == nil || body.Public == (body.Person != nil) {
			fail(w, 400, errors.New("choose a person or public access"))
			return
		}
		handle := ""
		if body.Person != nil {
			_, name, err := s.Federation.ResolveLogin(strings.TrimSpace(*body.Person), false)
			if err != nil || name == "" {
				fail(w, 400, gravitas.ErrInvalidUsername)
				return
			}
			handle = name
		}
		v, err := s.Store.Change(principal(r), r.PathValue("id"), handle, *body.Role)
		if err == nil {
			s.refreshAccess()
		}
		result(w, v, err)
	})
}

func (c *client) closeForAccess() {
	c.once.Do(func() {
		close(c.done)
		_ = c.conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(4403, "Access changed"), time.Now().Add(time.Second))
		_ = c.conn.Close()
	})
}

// Re-evaluate open rooms on every move or policy change, including descendants.
// The room lock also guards replay and broadcast, so no new frames can slip
// through a revoked connection after the change has been acknowledged.
func (s *Server) refreshAccess() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, room := range s.rooms {
		room.mu.Lock()
		for c := range room.clients {
			if s.Store.Role(c.actor, id) != c.role {
				delete(room.clients, c)
				c.closeForAccess()
			}
		}
		room.mu.Unlock()
	}
}
