package server

import (
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"office/backend/internal/gravitas"
	"office/backend/internal/store"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// All identities use the test authority; no real accounts or IAM calls.
func sharingFixture(t *testing.T, web string) (*Server, map[string]*http.Cookie) {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := st.AssignLegacy("@owner:gravitas.cool"); err != nil {
		t.Fatal(err)
	}
	svc := New(st, web, "")
	t.Cleanup(svc.Close)
	c, auth, authority := officeBoundFixture(t)
	svc.Federation = c
	users := map[string]*http.Cookie{}
	for i, name := range []string{"owner", "reader", "visitor", "old"} {
		auth.Subject = "subject-" + name
		auth.Username = name
		auth.UserID = "@" + name + ":gravitas.cool"
		if name == "old" {
			auth.Username = ""
			auth.UserID = ""
		}
		auth.CheckToken = base64.RawURLEncoding.EncodeToString([]byte(strings.Repeat(string(rune('a'+i)), 32)))
		authority.auth[auth.CheckToken] = auth
		users[name] = officeCookie(t, c, auth)
	}
	return svc, users
}

func TestSharingHTTPAndLiveRooms(t *testing.T) {
	svc, users := sharingFixture(t, "")
	handler := svc.Handler()
	hs := httptest.NewServer(handler)
	defer hs.Close()
	call := func(user, method, path, body string, code int) string {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("X-Gravitas-CSRF", "1")
		if users[user] != nil {
			r.AddCookie(users[user])
		} else if user != "" {
			r.Header.Set("X-Office-Link", user)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatalf("%s %s returned %d: %s", method, path, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	stale := httptest.NewRequest("GET", "/api/workspace", nil)
	stale.AddCookie(users["owner"])
	stale.Header.Set("X-Office-Account", "other-tab")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, stale)
	if response.Code != 409 {
		t.Fatal("cross-account request accepted")
	}
	call("old", "GET", "/auth/gravitas/session", "", 401)
	call("old", "GET", "/api/workspace", "", 401)
	if strings.Contains(call("reader", "GET", "/api/workspace", "", 200), "Welcome") {
		t.Fatal("legacy content disclosed")
	}
	if !strings.Contains(call("owner", "GET", "/api/workspace", "", 200), "Welcome") {
		t.Fatal("legacy content missing")
	}
	call("reader", "GET", "/api/sharing/studio", "", 403)
	call("reader", "PATCH", "/api/documents/welcome", `{"name":"stolen"}`, 403)
	call("owner", "PATCH", "/api/sharing/studio", `{"person":"","role":"viewer"}`, 400)
	call("owner", "PATCH", "/api/sharing/studio", `{"public":true,"role":"owner"}`, 400)
	call("owner", "PATCH", "/api/sharing/studio", `{"person":"bad username","role":"editor"}`, 400)
	ws := func(user string, code int) *websocket.Conn {
		t.Helper()
		d := *websocket.DefaultDialer
		h := http.Header{}
		if users[user] != nil {
			h.Set("Cookie", users[user].String())
		} else if user != "" {
			d.Subprotocols = []string{linkProtocol + user}
		}
		c, res, err := d.Dial("ws"+strings.TrimPrefix(hs.URL, "http")+"/api/documents/welcome/ws", h)
		if res == nil || res.StatusCode != code {
			t.Fatalf("socket expected %d, got %v %v", code, res, err)
		}
		if code != 101 {
			return nil
		}
		t.Cleanup(func() { c.Close() })
		ready(t, c)
		return c
	}
	closed := func(c *websocket.Conn) {
		t.Helper()
		c.SetReadDeadline(time.Now().Add(2 * time.Second))
		for {
			_, _, err := c.ReadMessage()
			if err != nil {
				if !websocket.IsCloseError(err, 4403) {
					t.Fatal(err)
				}
				return
			}
		}
	}
	ws("reader", 403)
	call("owner", "PATCH", "/api/sharing/studio", `{"person":"reader","role":"editor"}`, 200)
	call("reader", "DELETE", "/api/documents/welcome", "", 403)
	call("reader", "PATCH", "/api/sharing/studio", `{"public":true,"role":"editor"}`, 403)
	c := ws("reader", 101)
	call("owner", "PATCH", "/api/sharing/welcome", `{"person":"reader","role":"viewer"}`, 200)
	closed(c)
	before, _ := svc.Store.ReadJournal("welcome")
	c = ws("reader", 101)
	if err := c.WriteMessage(websocket.BinaryMessage, []byte{Update, 1, 2}); err != nil {
		t.Fatal(err)
	}
	closed(c)
	after, _ := svc.Store.ReadJournal("welcome")
	if len(after) != len(before) {
		t.Fatal("viewer update persisted")
	}
	var share store.Sharing
	if err := json.Unmarshal([]byte(call("owner", "PATCH", "/api/sharing/studio", `{"public":true,"role":"editor"}`, 200)), &share); err != nil || share.Token == "" {
		t.Fatalf("no public link: %v", err)
	}
	mixed := httptest.NewRequest("GET", "/api/workspace", nil)
	mixed.AddCookie(users["visitor"])
	mixed.Header.Set("X-Office-Link", share.Token)
	response = httptest.NewRecorder()
	handler.ServeHTTP(response, mixed)
	if response.Code != 409 || !strings.Contains(response.Body.String(), "account changed") {
		t.Fatal("signed-in browser stayed in guest mode")
	}
	call(share.Token, "GET", "/api/workspace", "", 200)
	call(share.Token, "GET", "/api/sharing/studio", "", 401)
	call(share.Token, "POST", "/api/documents", `{"name":"Guest home"}`, 403)
	call(share.Token, "POST", "/api/documents", `{"name":"New","folderId":"studio"}`, 200)
	if strings.Contains(call("visitor", "GET", "/api/workspace", "", 200), "Welcome") {
		t.Fatal("unvisited public link listed")
	}
	call("visitor", "POST", "/api/links/open", `{"token":"`+share.Token+`"}`, 200)
	if !strings.Contains(call("visitor", "GET", "/api/workspace", "", 200), "Welcome") {
		t.Fatal("public visit not remembered")
	}
	call("", "POST", "/api/links/open", `{"token":"`+share.Token+`","documentId":"welcome"}`, 401)
	call("visitor", "POST", "/api/links/open", `{"token":"`+share.Token+`","documentId":"welcome","handle":"@owner:gravitas.cool"}`, 400)
	call("visitor", "POST", "/api/links/open", `{"token":"`+share.Token+`","documentId":"welcome"}`, 200)
	call("visitor", "GET", "/api/sharing/welcome", "", 403)
	history := call("owner", "GET", "/api/sharing/welcome", "", 200)
	if !strings.Contains(history, `"handle":"@visitor:gravitas.cool"`) || strings.Contains(history, "subject-visitor") {
		t.Fatalf("expected only verified handle in owner history: %s", history)
	}
	c = ws(share.Token, 101)
	if err := c.WriteMessage(websocket.BinaryMessage, []byte{Update, 9, 8}); err != nil || frame(t, c)[0] != Ack {
		t.Fatal("public editor could not save")
	}
	call("owner", "PATCH", "/api/sharing/studio", `{"public":true,"role":"none"}`, 200)
	closed(c)
	ws(share.Token, 403)
	ws("visitor", 403)
	call(share.Token, "GET", "/api/workspace", "", 403)
	call("visitor", "POST", "/api/links/open", `{"token":"`+share.Token+`"}`, 403)
	ws("reader", 101)
}

func TestForeignIssuerCannotClaimLocalHandle(t *testing.T) {
	svc, _ := sharingFixture(t, "")
	actor := svc.account(gravitas.AppSession{Authorization: gravitas.Authorization{Identity: gravitas.Identity{Issuer: "https://other.example", Subject: "same", UserID: "@owner:gravitas.cool"}}})
	if actor.Handle != "" {
		t.Fatal("untrusted issuer supplied local handle")
	}
}

// Started by sharing.spec.ts in a disposable test process. The fixture selects
// synthetic sessions only on the loopback test server, never in the app binary.
func TestSharingBrowserFixture(t *testing.T) {
	web := os.Getenv("OFFICE_SHARING_TEST_WEB")
	if web == "" {
		t.Skip("launched by Playwright")
	}
	svc, users := sharingFixture(t, web)
	svc.AllowedOrigin = svc.Federation.AppURL
	handler := svc.Handler()
	hs := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if ck, err := r.Cookie("fixture"); err == nil && users[ck.Value] != nil {
			r.AddCookie(users[ck.Value])
		}
		if r.Header.Get("Origin") == "http://"+r.Host {
			r.Header.Set("Origin", svc.Federation.AppURL)
		}
		handler.ServeHTTP(w, r)
	}))
	defer hs.Close()
	if err := json.NewEncoder(os.Stdout).Encode(map[string]string{"url": hs.URL}); err != nil {
		t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, os.Stdin)
}
