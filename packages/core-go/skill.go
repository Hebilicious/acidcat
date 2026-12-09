package acidcat

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"go.yaml.in/yaml/v4"

	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/template"
)

var skillNameRegex = regexp.MustCompile(facts.MCPSkillNamePattern)

type Skill struct {
	Name        string
	files       map[string][]byte
	frontmatter map[string]any
}

func NewSkill(name string) Skill {
	return Skill{
		Name:  name,
		files: map[string][]byte{},
	}
}

func (s Skill) File(path string, data []byte) Skill {
	if s.files == nil {
		s.files = map[string][]byte{}
	}
	copied := make([]byte, len(data))
	copy(copied, data)
	s.files[path] = copied
	return s
}

func (s Skill) Frontmatter(frontmatter map[string]any) Skill {
	if frontmatter == nil {
		s.frontmatter = map[string]any{}
		return s
	}
	s.frontmatter = DeepCopyMap(frontmatter)
	return s
}

func ReadSkillDir(name, directory string) (Skill, error) {
	skill := NewSkill(name)
	type dirItem struct {
		dir    string
		prefix string
	}
	pending := []dirItem{{dir: directory, prefix: ""}}
	for len(pending) > 0 {
		current := pending[len(pending)-1]
		pending = pending[:len(pending)-1]
		entries, err := os.ReadDir(current.dir)
		if err != nil {
			return Skill{}, err
		}
		for _, entry := range entries {
			entryName := entry.Name()
			if !utf8.ValidString(entryName) {
				return Skill{}, fmt.Errorf("the file name %q is not UTF-8", entryName)
			}
			rel := current.prefix + entryName
			mode := entry.Type()
			if mode&fs.ModeSymlink != 0 {
				continue
			}
			full := filepath.Join(current.dir, entryName)
			if entry.IsDir() {
				pending = append(pending, dirItem{dir: full, prefix: rel + "/"})
			} else if mode.IsRegular() {
				data, err := os.ReadFile(full)
				if err != nil {
					return Skill{}, err
				}
				skill = skill.File(rel, data)
			}
		}
	}
	return skill, nil
}

func IsSkillName(name string) bool {
	return len(name) <= facts.MCPSkillNameMaxLength && skillNameRegex.MatchString(name)
}

func targetSkills(name string, surfaces []string, options map[string]any, problems *[]string) []string {
	if options == nil {
		return nil
	}
	rawMCP, exists := options["mcp"]
	if !exists {
		return nil
	}
	place := "target " + name
	addProblem := func(tmpl, skillName string) {
		*problems = append(*problems, template.Filled(
			tmpl,
			"where", place,
			"name", skillName,
			"maxLength", strconv.Itoa(facts.MCPSkillNameMaxLength),
		))
	}
	mcpObj, ok := rawMCP.(map[string]any)
	if !ok {
		addProblem(facts.SkillMessageOptionsNotObject, "")
		return nil
	}
	if !slices.Contains(surfaces, "mcp") {
		addProblem(facts.SkillMessageNoMCPSurface, "")
	}
	rawSkills, exists := mcpObj["skills"]
	if !exists {
		return nil
	}
	var listed []any
	switch v := rawSkills.(type) {
	case []any:
		listed = v
	case []string:
		listed = make([]any, len(v))
		for i, item := range v {
			listed[i] = item
		}
	default:
		addProblem(facts.SkillMessageSkillsNotList, "")
		return nil
	}
	var skills []string
	for _, raw := range listed {
		skillName, ok := raw.(string)
		if ok && IsSkillName(skillName) {
			if slices.Contains(skills, skillName) {
				addProblem(facts.SkillMessageSkillTwice, skillName)
			} else {
				skills = append(skills, skillName)
			}
		} else {
			rawJSON, _ := json.Marshal(raw)
			addProblem(facts.SkillMessageBadName, string(rawJSON))
		}
	}
	return skills
}

type SkillFile struct {
	Path     string
	URI      string
	Size     int
	Digest   string
	MIMEType string
	IsText   bool
	Text     string
	Blob     []byte
}

func (f SkillFile) ContentMember() (string, string) {
	if f.IsText {
		return "text", f.Text
	}
	return "blob", base64.StdEncoding.EncodeToString(f.Blob)
}

type ServedSkill struct {
	Name        string
	URI         string
	Frontmatter map[string]any
	Files       []SkillFile
}

func (s *ServedSkill) Description() string {
	desc, _ := s.Frontmatter["description"].(string)
	return desc
}

func SkillURI(name, path string) string {
	return facts.MCPSkillScheme + "://" + name + "/" + path
}

func buildServedSkill(name string, given *Skill) (*ServedSkill, string) {
	if given == nil || len(given.files) == 0 {
		return nil, facts.SkillMessageNoFiles
	}
	if len(given.files) > facts.MCPSkillMaxFiles {
		return nil, template.Filled(
			facts.SkillMessageTooManyFiles,
			"count", strconv.Itoa(len(given.files)),
			"most", strconv.Itoa(facts.MCPSkillMaxFiles),
		)
	}
	paths := make([]string, 0, len(given.files))
	for p := range given.files {
		paths = append(paths, p)
	}
	slices.Sort(paths)

	for _, p := range paths {
		if problem := skillPathProblem(p); problem != "" {
			return nil, problem
		}
	}
	totalSize := 0
	for _, p := range paths {
		totalSize += len(given.files[p])
	}
	if totalSize > facts.MCPSkillMaxBytes {
		return nil, template.Filled(
			facts.SkillMessageTooManyBytes,
			"size", strconv.Itoa(totalSize),
			"most", strconv.Itoa(facts.MCPSkillMaxBytes),
		)
	}
	skillMD, ok := given.files[facts.MCPSkillFile]
	if !ok {
		return nil, facts.SkillMessageNoSkillFile
	}
	var fm map[string]any
	var problem string
	if given.frontmatter != nil {
		fm, problem = validateFrontmatter(given.frontmatter)
	} else {
		var skillText *string
		if utf8.Valid(skillMD) {
			s := string(skillMD)
			skillText = &s
		}
		fm, problem = parseFrontmatter(skillText)
	}
	if problem != "" {
		return nil, problem
	}
	fmName, _ := fm["name"].(string)
	if fmName != name {
		rawName, _ := json.Marshal(fm["name"])
		return nil, template.Filled(facts.SkillMessageOtherName, "name", string(rawName))
	}

	files := make([]SkillFile, 0, len(paths))
	for _, p := range paths {
		data := given.files[p]
		sum := sha256.Sum256(data)
		isText := utf8.Valid(data)
		sf := SkillFile{
			Path:     p,
			URI:      SkillURI(name, p),
			Size:     len(data),
			Digest:   "sha256:" + hex.EncodeToString(sum[:]),
			MIMEType: skillMediaType(p, isText),
			IsText:   isText,
		}
		if isText {
			sf.Text = string(data)
		} else {
			copied := make([]byte, len(data))
			copy(copied, data)
			sf.Blob = copied
		}
		files = append(files, sf)
	}
	return &ServedSkill{
		Name:        name,
		URI:         SkillURI(name, facts.MCPSkillFile),
		Frontmatter: fm,
		Files:       files,
	}, ""
}

func skillPathProblem(path string) string {
	for seg := range strings.SplitSeq(path, "/") {
		if seg == "" || seg == "." || seg == ".." || strings.Contains(seg, `\`) {
			rawPath, _ := json.Marshal(path)
			rawSeg, _ := json.Marshal(seg)
			return template.Filled(
				facts.SkillMessageBadPath,
				"path", string(rawPath),
				"segment", string(rawSeg),
			)
		}
	}
	return ""
}

func skillMediaType(path string, isUTF8 bool) string {
	if strings.HasSuffix(path, ".md") {
		return facts.MCPSkillMarkdownMediaType
	}
	if isUTF8 {
		return facts.MCPSkillTextMediaType
	}
	return facts.MCPSkillBinaryMediaType
}

func extractFrontmatterText(text string) (string, bool) {
	var rest string
	if strings.HasPrefix(text, "---\n") {
		rest = text[4:]
	} else if strings.HasPrefix(text, "---\r\n") {
		rest = text[5:]
	} else {
		return "", false
	}
	offset := 0
	for offset < len(rest) {
		nl := strings.IndexByte(rest[offset:], '\n')
		var line string
		var next int
		if nl == -1 {
			line = rest[offset:]
			next = len(rest)
		} else {
			line = rest[offset : offset+nl]
			next = offset + nl + 1
		}
		bare := strings.TrimSuffix(line, "\r")
		if bare == "---" {
			return rest[:offset], true
		}
		offset = next
	}
	return "", false
}

func parseFrontmatter(text *string) (map[string]any, string) {
	if text == nil {
		return nil, facts.SkillMessageNoFrontmatter
	}
	yamlText, ok := extractFrontmatterText(*text)
	if !ok {
		return nil, facts.SkillMessageNoFrontmatter
	}
	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(yamlText), &doc); err != nil {
		return nil, template.Filled(facts.SkillMessageBadYAML, "error", err.Error())
	}
	if doc.Kind != yaml.DocumentNode || len(doc.Content) != 1 {
		return nil, facts.SkillMessageNotJSONMapping
	}
	val, ok := yamlNodeToJSON(doc.Content[0])
	if !ok {
		return nil, facts.SkillMessageNotJSONMapping
	}
	mapping, ok := val.(map[string]any)
	if !ok {
		return nil, facts.SkillMessageNotJSONMapping
	}
	return validateFrontmatter(mapping)
}

func validateFrontmatter(mapping map[string]any) (map[string]any, string) {
	if mapping == nil {
		return nil, facts.SkillMessageNotJSONMapping
	}
	if _, err := json.Marshal(mapping); err != nil {
		return nil, facts.SkillMessageNotJSONMapping
	}
	if _, ok := mapping["name"].(string); !ok {
		return nil, facts.SkillMessageNoNameOrDescription
	}
	if _, ok := mapping["description"].(string); !ok {
		return nil, facts.SkillMessageNoNameOrDescription
	}
	return DeepCopyMap(mapping), ""
}

func yamlNodeToJSON(node *yaml.Node) (any, bool) {
	if node == nil {
		return nil, false
	}
	switch node.Kind {
	case yaml.AliasNode:
		return nil, false
	case yaml.MappingNode:
		if len(node.Content)%2 != 0 {
			return nil, false
		}
		out := make(map[string]any, len(node.Content)/2)
		for i := 0; i < len(node.Content); i += 2 {
			kNode := node.Content[i]
			vNode := node.Content[i+1]
			kVal, ok := yamlNodeToJSON(kNode)
			if !ok {
				return nil, false
			}
			kStr, ok := kVal.(string)
			if !ok {
				return nil, false
			}
			vVal, ok := yamlNodeToJSON(vNode)
			if !ok {
				return nil, false
			}
			out[kStr] = vVal
		}
		return out, true
	case yaml.SequenceNode:
		out := make([]any, 0, len(node.Content))
		for _, child := range node.Content {
			v, ok := yamlNodeToJSON(child)
			if !ok {
				return nil, false
			}
			out = append(out, v)
		}
		return out, true
	case yaml.ScalarNode:
		return yamlScalarToJSON(node)
	default:
		return nil, false
	}
}

func yamlScalarToJSON(node *yaml.Node) (any, bool) {
	if node.Style != 0 && node.Tag != "!!null" && node.Tag != "!!bool" && node.Tag != "!!int" && node.Tag != "!!float" {
		return node.Value, true
	}
	switch node.Tag {
	case "!!str":
		return node.Value, true
	case "!!null":
		return nil, true
	case "!!bool":
		switch node.Value {
		case "true", "True", "TRUE":
			return true, true
		case "false", "False", "FALSE":
			return false, true
		default:
			return node.Value, true
		}
	case "!!int":
		if i, ok := parseYAML12Int(node.Value); ok {
			return float64(i), true
		}
		return nil, false
	case "!!float":
		if f, ok := parseYAML12Float(node.Value); ok {
			if math.IsNaN(f) || math.IsInf(f, 0) {
				return nil, false
			}
			return f, true
		}
		return nil, false
	default:
		return resolveYAML12CoreScalar(node.Value)
	}
}

func parseYAML12Int(s string) (int64, bool) {
	if strings.HasPrefix(s, "0o") {
		v, err := strconv.ParseInt(s[2:], 8, 64)
		return v, err == nil
	}
	if strings.HasPrefix(s, "0x") {
		v, err := strconv.ParseInt(s[2:], 16, 64)
		return v, err == nil
	}
	v, err := strconv.ParseInt(s, 10, 64)
	return v, err == nil
}

func parseYAML12Float(s string) (float64, bool) {
	f, err := strconv.ParseFloat(s, 64)
	return f, err == nil
}

func resolveYAML12CoreScalar(s string) (any, bool) {
	switch s {
	case "", "~", "null", "Null", "NULL":
		return nil, true
	case "true", "True", "TRUE":
		return true, true
	case "false", "False", "FALSE":
		return false, true
	case ".inf", ".Inf", ".INF", "+.inf", "+.Inf", "+.INF", "-.inf", "-.Inf", "-.INF", ".nan", ".NaN", ".NAN":
		return nil, false
	}
	if i, ok := parseYAML12Int(s); ok {
		return float64(i), true
	}
	if f, ok := parseYAML12Float(s); ok && !math.IsNaN(f) && !math.IsInf(f, 0) {
		return f, true
	}
	return s, true
}
