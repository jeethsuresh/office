package store

import (
	"errors"
	"maps"
	"slices"
	"time"
)

type Role string

const (
	Owner  Role = "owner"
	Editor Role = "editor"
	Viewer Role = "viewer"
	None   Role = "none"
)

var ErrForbidden = errors.New("you don't have access to this item")
var ErrLink = errors.New("this sharing link is no longer available")

// ID is the authenticated issuer and subject, never a display name. Link-only
// visitors have neither ID nor Handle. Local is reserved for the desktop server.
type Principal struct {
	ID, Handle, Link string
	Local            bool
}
type Grant struct {
	Account string `json:"account,omitempty"`
	Role    Role   `json:"role"`
}

// LinkOpen is an owner-visible record, never a permission. The immutable
// account ID keys the stored map but is not included in sharing responses.
type LinkOpen struct {
	Handle   string    `json:"handle"`
	OpenedAt time.Time `json:"openedAt"`
}
type Policy struct {
	LinkOpens map[string]LinkOpen `json:"linkOpens,omitempty"`
	Owner     string              `json:"owner"`
	People    map[string]Grant    `json:"people,omitempty"`
	Public    Role                `json:"public,omitempty"`
	Token     string              `json:"token,omitempty"`
	Visits    map[string]bool     `json:"visits,omitempty"`
}
type Access struct {
	Role   Role `json:"role,omitempty"`
	Shared bool `json:"shared,omitempty"`
}
type Sharing struct {
	LinkOpens       []LinkOpen      `json:"linkOpens,omitempty"`
	People          map[string]Role `json:"people"`
	Inherited       map[string]Role `json:"inherited"`
	Public          Role            `json:"public"`
	InheritedPublic Role            `json:"inheritedPublic"`
	Token           string          `json:"token,omitempty"`
	HasParent       bool            `json:"hasParent"`
}

// Store policies alongside the tree so moves and grants survive the same
// atomic commit. The API only returns a projected tree, never this metadata.
func (s *Store) setPolicy(id string, p Policy) {
	s.workspace.Policies = maps.Clone(s.workspace.Policies)
	if s.workspace.Policies == nil {
		s.workspace.Policies = make(map[string]Policy)
	}
	if p.Owner == "" {
		delete(s.workspace.Policies, id)
	} else {
		s.workspace.Policies[id] = p
	}
}

// AssignLegacy reserves only unowned, pre-sharing items for the configured
// identity. A different account signing in first cannot take ownership.
func (s *Store) AssignLegacy(handle string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if handle == "" {
		return ErrForbidden
	}
	old := s.workspace
	policies := maps.Clone(old.Policies)
	if policies == nil {
		policies = make(map[string]Policy)
	}
	for id := range old.parents() {
		if policies[id].Owner == "" {
			policies[id] = Policy{Owner: handle}
		}
	}
	if len(policies) == len(old.Policies) {
		return nil
	}
	s.workspace.Policies = policies
	return s.commit(old)
}

// Bind pending handles to immutable account IDs on authenticated use. A
// recycled username must not inherit the old subject's accepted grants.
func (s *Store) SignIn(a Principal) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if a.ID == "" {
		return ErrForbidden
	}
	old := s.workspace
	changed := false
	if old.Homes[a.ID] == "" {
		s.workspace.Homes = maps.Clone(old.Homes)
		if s.workspace.Homes == nil {
			s.workspace.Homes = make(map[string]string)
		}
		s.workspace.Homes[a.ID] = NewID()
		changed = true
	}
	if a.Handle != "" {
		var policies map[string]Policy
		for id, p := range old.Policies {
			g, invited := p.People[a.Handle]
			if p.Owner != a.Handle && !(invited && g.Account == "") {
				continue
			}
			if policies == nil {
				policies = maps.Clone(old.Policies)
			}
			if p.Owner == a.Handle {
				p.Owner = a.ID
			}
			if invited && g.Account == "" {
				p.People = maps.Clone(p.People)
				g.Account = a.ID
				p.People[a.Handle] = g
			}
			policies[id] = p
		}
		if policies != nil {
			s.workspace.Policies = policies
			changed = true
		}
	}
	if !changed {
		return nil
	}
	return s.commit(old)
}

func (w Workspace) parents() map[string]string {
	parents := make(map[string]string, len(w.Documents)+len(w.Folders))
	for _, f := range w.Folders {
		parents[f.ID] = f.ParentID
	}
	for _, d := range w.Documents {
		parents[d.ID] = d.FolderID
	}
	return parents
}

func (w Workspace) chain(id string, parents map[string]string) []string {
	var path []string
	for id != "" && len(path) <= len(parents) {
		parent, ok := parents[id]
		if !ok {
			return nil
		}
		path = append(path, id)
		id = parent
	}
	if id != "" {
		return nil
	}
	return path
}

// Nearest per-person rule takes precedence over link access. A public
// restriction cuts off ancestor links, including previously recorded visits.
func (w Workspace) role(a Principal, path []string) Role {
	if len(path) == 0 {
		return None
	}
	if a.Local || (a.ID != "" && w.Policies[path[0]].Owner == a.ID) {
		return Owner
	}
	var public Role
	var viaLink, blocked bool
	for _, id := range path {
		p := w.Policies[id]
		if a.ID != "" {
			if g, ok := p.People[a.Handle]; ok && (g.Account == "" || g.Account == a.ID) {
				return g.Role
			}
		}
		if p.Public == None {
			blocked = true
		}
		if blocked {
			continue
		}
		if public == "" {
			public = p.Public
		}
		if p.Token != "" && (p.Token == a.Link || (a.ID != "" && p.Visits[a.ID])) {
			viaLink = true
		}
	}
	if viaLink && (public == Viewer || public == Editor) {
		return public
	}
	return None
}

func (w Workspace) sharing(path []string) Sharing {
	p := w.Policies[path[0]]
	v := Sharing{People: map[string]Role{}, Inherited: map[string]Role{}, Public: p.Public, Token: p.Token, HasParent: len(path) > 1}
	for name, g := range p.People {
		v.People[name] = g.Role
	}
	for _, id := range path[1:] {
		ancestor := w.Policies[id]
		for name, g := range ancestor.People {
			if _, ok := v.Inherited[name]; !ok {
				v.Inherited[name] = g.Role
			}
		}
		if v.InheritedPublic == "" {
			v.InheritedPublic = ancestor.Public
			if v.Public == "" {
				v.Token = ancestor.Token
			}
		}
	}
	return v
}
func (v Sharing) shared() bool {
	public := v.Public
	if public == "" {
		public = v.InheritedPublic
	}
	if public == Viewer || public == Editor {
		return true
	}
	for _, r := range v.People {
		if r != None {
			return true
		}
	}
	for name, r := range v.Inherited {
		if r != None && v.People[name] == "" {
			return true
		}
	}
	return false
}

func (s *Store) Role(a Principal, id string) Role {
	s.mu.Lock()
	defer s.mu.Unlock()
	w := s.workspace
	return w.role(a, w.chain(id, w.parents()))
}

// Only owner requests need the history. Keep it out of workspace projections.
func (w Workspace) sharingDetails(path []string) Sharing {
	v := w.sharing(path)
	v.LinkOpens = slices.Collect(maps.Values(w.Policies[path[0]].LinkOpens))
	slices.SortFunc(v.LinkOpens, func(a, b LinkOpen) int { return b.OpenedAt.Compare(a.OpenedAt) })
	return v
}

func (s *Store) Sharing(a Principal, id string) (Sharing, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	w := s.workspace
	path := w.chain(id, w.parents())
	if a.Local || w.role(a, path) != Owner {
		return Sharing{}, ErrForbidden
	}
	return w.sharingDetails(path), nil
}

// An empty role removes the local override, restoring inheritance.
func (s *Store) Change(a Principal, id, handle string, role Role) (Sharing, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	old := s.workspace
	path := old.chain(id, old.parents())
	if a.Local || old.role(a, path) != Owner || (handle != "" && handle == a.Handle) {
		return Sharing{}, ErrForbidden
	}
	if !slices.Contains([]Role{"", None, Viewer, Editor}, role) {
		return Sharing{}, errors.New("invalid access level")
	}
	p := old.Policies[id]
	if handle == "" {
		p.Public = role
		if role == None || role == "" {
			p.Token = ""
			p.Visits = nil
		} else if p.Token == "" {
			p.Token = NewID() + NewID()
		}
	} else {
		p.People = maps.Clone(p.People)
		if p.People == nil {
			p.People = make(map[string]Grant)
		}
		if role == "" {
			delete(p.People, handle)
		} else {
			g := p.People[handle]
			g.Role = role
			p.People[handle] = g
		}
	}
	s.setPolicy(id, p)
	if err := s.commit(old); err != nil {
		return Sharing{}, err
	}
	return s.workspace.sharingDetails(path), nil
}

// Visit saves a revocable bookmark on the grant and records the specific
// document opened. A folder bookmark alone says nothing about its children.
func (s *Store) Visit(a Principal, token, documentID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	old := s.workspace
	if a.ID == "" || token == "" {
		return ErrLink
	}
	for id, p := range old.Policies {
		if p.Token != token {
			continue
		}
		// Older clients only send the token for a direct document link.
		if documentID == "" && s.hasDocument(id) {
			documentID = id
		}
		if documentID != "" {
			path := old.chain(documentID, old.parents())
			// Check this exact token independently of any other grants, then
			// enforce per-account restrictions even for a valid public URL.
			a.Link = token
			if !s.hasDocument(documentID) || old.role(Principal{Link: token}, path) == None || old.role(a, path) == None {
				return ErrLink
			}
		}
		bookmark := p.Owner != a.ID && !p.Visits[a.ID]
		if bookmark {
			p.Visits = maps.Clone(p.Visits)
			if p.Visits == nil {
				p.Visits = make(map[string]bool)
			}
			p.Visits[a.ID] = true
			s.setPolicy(id, p)
		}
		if documentID != "" && a.Handle != "" {
			doc := s.workspace.Policies[documentID]
			doc.LinkOpens = maps.Clone(doc.LinkOpens)
			if doc.LinkOpens == nil {
				doc.LinkOpens = make(map[string]LinkOpen)
			}
			doc.LinkOpens[a.ID] = LinkOpen{Handle: a.Handle, OpenedAt: time.Now().UTC()}
			s.setPolicy(documentID, doc)
		} else if !bookmark {
			return nil
		}
		return s.commit(old)
	}
	return ErrLink
}

func (s *Store) View(a Principal) (Workspace, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	w := s.workspace
	home := w.Homes[a.ID]
	if a.Local {
		home = w.ID
	} else if a.ID == "" {
		if a.Link == "" {
			return Workspace{}, ErrForbidden
		}
		for id, p := range w.Policies {
			if p.Token == a.Link {
				home = "link-" + id
				break
			}
		}
		if home == "" {
			return Workspace{}, ErrLink
		}
	}
	out := Workspace{ID: home, Folders: []Folder{}, Documents: []Document{}}
	parents := w.parents()
	visible := map[string]bool{}
	access := func(id string) Access {
		path := w.chain(id, parents)
		role := w.role(a, path)
		return Access{Role: role, Shared: role != Owner || w.sharing(path).shared()}
	}
	for _, f := range w.Folders {
		f.Access = access(f.ID)
		if f.Role == None {
			continue
		}
		visible[f.ID] = true
		out.Folders = append(out.Folders, f)
	}
	for i, f := range out.Folders {
		if !visible[f.ParentID] {
			out.Folders[i].ParentID = ""
		}
	}
	for _, d := range w.Documents {
		d.Access = access(d.ID)
		if d.Role == None {
			continue
		}
		if !visible[d.FolderID] {
			d.FolderID = ""
		}
		out.Documents = append(out.Documents, d)
	}
	return out, nil
}

func (w Workspace) creator(a Principal, parent string) (string, error) {
	if a.Local {
		return "", nil
	}
	if parent == "" {
		if a.ID == "" {
			return "", ErrForbidden
		}
		return a.ID, nil
	}
	role := w.role(a, w.chain(parent, w.parents()))
	if role != Owner && role != Editor {
		return "", ErrForbidden
	}
	return w.Policies[parent].Owner, nil
}
func (w Workspace) authorizeChange(a Principal, id string, parent *string) error {
	if a.Local {
		return nil
	}
	parents := w.parents()
	role := w.role(a, w.chain(id, parents))
	if role == Owner {
		if parent != nil && *parent != "" && w.Policies[*parent].Owner != a.ID {
			return ErrForbidden
		}
		return nil
	}
	if role == Editor && parent == nil {
		return nil
	}
	return ErrForbidden
}

// Notifications are limited to accounts with current access. Never send a
// document ID to every registered device just because it subscribed to "*".
func (s *Store) Recipients(id string) map[string]bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	w := s.workspace
	path := w.chain(id, w.parents())
	candidates := map[string]string{}
	for _, node := range path {
		p := w.Policies[node]
		candidates[p.Owner] = ""
		for account := range p.Visits {
			if _, ok := candidates[account]; !ok {
				candidates[account] = ""
			}
		}
		for handle, g := range p.People {
			if g.Account != "" {
				candidates[g.Account] = handle
			}
		}
	}
	out := map[string]bool{}
	for account, handle := range candidates {
		if account != "" && w.role(Principal{ID: account, Handle: handle}, path) != None {
			out[account] = true
		}
	}
	return out
}
