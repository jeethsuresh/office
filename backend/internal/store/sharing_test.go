package store

import (
	"bytes"
	"encoding/json"
	"errors"
	"reflect"
	"testing"
)

func account(name string) Principal {
	return Principal{ID: "https://gravitas.cool|subject-" + name, Handle: "@" + name + ":gravitas.cool"}
}
func mustView(t *testing.T, s *Store, a Principal) Workspace {
	t.Helper()
	v, err := s.View(a)
	if err != nil {
		t.Fatal(err)
	}
	return v
}
func mustChange(t *testing.T, s *Store, a Principal, id, person string, role Role) Sharing {
	t.Helper()
	v, err := s.Change(a, id, person, role)
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func TestPrivateHomesAndReservedMigration(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	jeeth, bob := account("jeeth"), account("bob")
	before, _ := s.ReadJournal("welcome")
	if err := s.AssignLegacy(jeeth.Handle); err != nil {
		t.Fatal(err)
	}
	if err := s.SignIn(bob); err != nil {
		t.Fatal(err)
	}
	b := mustView(t, s, bob)
	if b.ID == "" || len(b.Documents)+len(b.Folders) != 0 {
		t.Fatalf("first user saw legacy items: %+v", b)
	}
	doc, err := s.AddDocumentAs(bob, "Private", "")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SignIn(jeeth); err != nil {
		t.Fatal(err)
	}
	j := mustView(t, s, jeeth)
	if j.ID == "" || j.ID == b.ID || len(j.Documents) != 1 || j.Documents[0].ID != "welcome" || j.Documents[0].Shared || len(j.Folders) != 1 {
		t.Fatalf("homes mixed: %+v", j)
	}
	if s.Role(jeeth, doc.ID) != None || s.Role(bob, "welcome") != None {
		t.Fatal("private document leaked")
	}
	if _, err = s.AddFolderAs(bob, "not mine", "studio"); !errors.Is(err, ErrForbidden) {
		t.Fatal("private folder accepted a child")
	}
	if _, err = s.UpdateDocumentAs(bob, doc.ID, nil, &j.Folders[0].ID); !errors.Is(err, ErrForbidden) {
		t.Fatal("cross-owner move was allowed")
	}
	if err = s.DeleteDocumentAs(bob, "welcome"); !errors.Is(err, ErrForbidden) {
		t.Fatal("private document deleted")
	}
	if err = s.AppendAs(bob, "welcome", []byte{2}); !errors.Is(err, ErrForbidden) {
		t.Fatal("private journal changed")
	}
	s, err = Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.AssignLegacy(jeeth.Handle); err != nil {
		t.Fatal(err)
	}
	after, _ := s.ReadJournal("welcome")
	if !reflect.DeepEqual(before, after) || mustView(t, s, bob).ID != b.ID || s.Role(bob, doc.ID) != Owner {
		t.Fatal("migration changed content or reassigned a home")
	}
	recycled := Principal{ID: "other", Handle: jeeth.Handle}
	if err := s.SignIn(recycled); err != nil || s.Role(recycled, "welcome") != None {
		t.Fatal("username reuse took ownership")
	}
}

func TestDescendantsOverridesAndMoves(t *testing.T) {
	s, _ := Open(t.TempDir())
	a, b, c := account("alice"), account("bob"), account("carol")
	for _, u := range []Principal{a, b, c} {
		if err := s.SignIn(u); err != nil {
			t.Fatal(err)
		}
	}
	root, _ := s.AddFolderAs(a, "Shared", "")
	sub, _ := s.AddFolderAs(a, "Sub", root.ID)
	deep, _ := s.AddFolderAs(a, "Deep", sub.ID)
	doc, _ := s.AddDocumentAs(a, "Report", deep.ID)
	mustChange(t, s, a, root.ID, b.Handle, Editor)
	mustChange(t, s, a, root.ID, c.Handle, Viewer)
	if err := s.SignIn(b); err != nil {
		t.Fatal(err)
	}
	if s.Role(b, doc.ID) != Editor || s.Role(c, doc.ID) != Viewer || !mustView(t, s, a).Documents[0].Shared {
		t.Fatal("inheritance or badge missing")
	}
	created, err := s.AddDocumentAs(b, "New", deep.ID)
	if err != nil || s.Role(a, created.ID) != Owner || s.Role(c, created.ID) != Viewer {
		t.Fatal("new item did not inherit folder ownership and rules")
	}
	if _, err = s.AddDocumentAs(c, "No", deep.ID); !errors.Is(err, ErrForbidden) {
		t.Fatal("viewer created a document")
	}
	if _, err := s.Change(b, doc.ID, c.Handle, Editor); !errors.Is(err, ErrForbidden) {
		t.Fatal("editor could reshare")
	}
	if err := s.DeleteDocumentAs(b, doc.ID); !errors.Is(err, ErrForbidden) {
		t.Fatal("editor deleted owner's document")
	}
	home := ""
	if _, err := s.UpdateFolderAs(b, deep.ID, nil, &home); !errors.Is(err, ErrForbidden) {
		t.Fatal("editor moved a subtree")
	}
	mustChange(t, s, a, sub.ID, b.Handle, Viewer)
	if s.Role(b, doc.ID) != Viewer || !errors.Is(s.AppendAs(b, doc.ID, []byte{9}), ErrForbidden) {
		t.Fatal("downgrade ignored")
	}
	mustChange(t, s, a, deep.ID, b.Handle, None)
	mustChange(t, s, a, doc.ID, b.Handle, Editor)
	if s.Role(b, created.ID) != None || s.Role(b, doc.ID) != Editor || s.Role(c, doc.ID) != Viewer {
		t.Fatal("per-file rule not independent")
	}
	name := "Edited"
	renamed, err := s.UpdateDocumentAs(b, doc.ID, &name, nil)
	if err != nil || renamed.FolderID != "" || mustView(t, s, b).Documents[0].FolderID != "" {
		t.Fatal("hidden parent exposed")
	}
	if err := s.AppendAs(b, doc.ID, []byte{1, 2}); err != nil {
		t.Fatal(err)
	}
	mustChange(t, s, a, doc.ID, b.Handle, "")
	mustChange(t, s, a, deep.ID, b.Handle, "")
	if s.Role(b, doc.ID) != Viewer {
		t.Fatal("restoring inheritance failed")
	}
	if _, err = s.UpdateFolderAs(a, deep.ID, nil, &home); err != nil || s.Role(b, doc.ID) != None || s.Role(c, created.ID) != None {
		t.Fatal("move retained ancestor grants")
	}
	if mustView(t, s, a).Documents[0].Shared {
		t.Fatal("stale shared badge")
	}
}

func TestPublicVisitsAndSeparateInvitationRoles(t *testing.T) {
	dir := t.TempDir()
	s, _ := Open(dir)
	a, b, c := account("alice"), account("bob"), account("carol")
	for _, u := range []Principal{a, b, c} {
		if err := s.SignIn(u); err != nil {
			t.Fatal(err)
		}
	}
	root, _ := s.AddFolderAs(a, "Folder", "")
	sub, _ := s.AddFolderAs(a, "Sub", root.ID)
	doc, _ := s.AddDocumentAs(a, "Public", sub.ID)
	other, _ := s.AddDocumentAs(a, "Secret", "")
	token := mustChange(t, s, a, root.ID, "", Editor).Token
	guest := Principal{Link: token}
	if len(token) != 48 || s.Role(guest, doc.ID) != Editor || s.Role(guest, other.ID) != None || len(mustView(t, s, b).Documents) != 0 {
		t.Fatal("unvisited link visible or link scope invalid")
	}
	if err := s.Visit(b, token, ""); err != nil {
		t.Fatal(err)
	}
	if err := s.Visit(b, token, ""); err != nil {
		t.Fatal(err)
	}
	mustChange(t, s, a, root.ID, c.Handle, Viewer)
	if err := s.Visit(c, token, ""); err != nil {
		t.Fatal(err)
	}
	if err := s.SignIn(c); err != nil {
		t.Fatal(err)
	}
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(mustView(t, s, b).Documents) != 1 || s.Role(b, doc.ID) != Editor || s.Role(c, doc.ID) != Viewer {
		t.Fatal("visit lost or link overrode invitation")
	}
	raw, _ := json.Marshal(mustView(t, s, b))
	for _, v := range []string{a.ID, token, other.ID, c.Handle, "policies", "homes"} {
		if bytes.Contains(raw, []byte(v)) {
			t.Fatalf("metadata leaked %q", v)
		}
	}
	mustChange(t, s, a, sub.ID, "", Viewer)
	if s.Role(guest, doc.ID) != Viewer {
		t.Fatal("public downgrade ignored")
	}
	mustChange(t, s, a, sub.ID, "", None)
	if s.Role(guest, doc.ID) != None || s.Role(b, doc.ID) != None || s.Role(c, doc.ID) != Viewer {
		t.Fatal("public restriction affected named grants")
	}
	mustChange(t, s, a, sub.ID, "", "")
	mustChange(t, s, a, doc.ID, c.Handle, None)
	if s.Role(c, doc.ID) != None || s.Recipients(doc.ID)[c.ID] {
		t.Fatal("deny was bypassed by link or notifications")
	}
	mustChange(t, s, a, root.ID, "", None)
	next := mustChange(t, s, a, root.ID, "", Viewer)
	if next.Token == token || s.Role(guest, doc.ID) != None || s.Role(b, doc.ID) != None || !errors.Is(s.Visit(b, token, ""), ErrLink) {
		t.Fatal("disabled link was resurrected")
	}
}

func TestDocumentLinkOpensAreScopedAndSeparateFromAccess(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	owner, reader, other := account("owner"), account("reader"), account("other")
	folder, _ := s.AddFolderAs(owner, "Shared", "")
	doc, _ := s.AddDocumentAs(owner, "Read", folder.ID)
	sibling, _ := s.AddDocumentAs(owner, "Unread", folder.ID)
	private, _ := s.AddDocumentAs(owner, "Private", "")
	token := mustChange(t, s, owner, folder.ID, "", Viewer).Token
	if err := s.Visit(reader, token, ""); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{doc.ID, sibling.ID, folder.ID} {
		if details, err := s.Sharing(owner, id); err != nil || len(details.LinkOpens) != 0 {
			t.Fatal("folder bookmark counted as a document open")
		}
	}
	mustChange(t, s, owner, doc.ID, other.Handle, None)
	for _, tc := range []struct {
		who Principal
		id  string
	}{
		{other, doc.ID}, {reader, private.ID}, {Principal{Link: token}, doc.ID}, {reader, folder.ID},
	} {
		if err := s.Visit(tc.who, token, tc.id); !errors.Is(err, ErrLink) {
			t.Fatalf("unauthorized open for %q: %v", tc.id, err)
		}
	}
	if err := s.Visit(reader, token, doc.ID); err != nil {
		t.Fatal(err)
	}
	first, err := s.Sharing(owner, doc.ID)
	if err != nil || len(first.LinkOpens) != 1 || first.LinkOpens[0].Handle != reader.Handle || first.LinkOpens[0].OpenedAt.IsZero() {
		t.Fatalf("wrong link visitor: %+v, %v", first, err)
	}
	reader.Handle = "@renamed:gravitas.cool"
	if err := s.Visit(reader, token, doc.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Sharing(reader, doc.ID); !errors.Is(err, ErrForbidden) {
		t.Fatal("reader saw history")
	}
	for _, who := range []Principal{owner, reader, {Link: token}} {
		raw, _ := json.Marshal(mustView(t, s, who))
		if bytes.Contains(raw, []byte("linkOpens")) || bytes.Contains(raw, []byte(reader.Handle)) {
			t.Fatal("workspace leaked visitor history")
		}
	}
	mustChange(t, s, owner, folder.ID, "", None)
	s, err = Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	details, err := s.Sharing(owner, doc.ID)
	if err != nil || len(details.LinkOpens) != 1 || details.LinkOpens[0].Handle != reader.Handle || details.LinkOpens[0].OpenedAt.Before(first.LinkOpens[0].OpenedAt) {
		t.Fatalf("lost or duplicated visitor: %+v, %v", details, err)
	}
	if s.Role(reader, doc.ID) != None || s.Recipients(doc.ID)[reader.ID] {
		t.Fatal("history granted access after revocation")
	}
	if s.List().Documents[1].UpdatedAt != doc.UpdatedAt {
		t.Fatal("open changed the document timestamp")
	}
	if details, _ := s.Sharing(owner, sibling.ID); len(details.LinkOpens) != 0 {
		t.Fatal("unopened sibling logged")
	}
}
