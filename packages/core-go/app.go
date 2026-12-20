package acidcat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"reflect"
	"slices"
	"sync"
	"unsafe"

	"github.com/Hebilicious/acidcat/packages/catalog/go"
	"github.com/Hebilicious/acidcat/packages/core-go/verdict"
)

type Target = catalog.Target
type OutputView = catalog.OutputView

type Call[C, F any] struct {
	context     C
	target      string
	application *Application[C]
	attachments *CallAttachments
}

func (c *Call[C, F]) Target() string {
	return c.target
}

func (c *Call[C, F]) Context() C {
	return c.context
}

func (c *Call[C, F]) Application() *Application[C] {
	return c.application
}

func (c *Call[C, F]) Attachments() *CallAttachments {
	return c.attachments
}

func (c *Call[C, F]) Fail(failure F) error {
	return Fail(failure)
}

func (c *Call[C, F]) FailCall(kind Kind, message string) error {
	return FailCall(kind, message)
}

type Subscription[C any] struct {
	supports    func(reflect.Type) bool
	pooled      bool
	context     C
	target      string
	application *Application[C]
	cursor      string
	hasCursor   bool
	maxAgeMs    *uint64
}

func (s *Subscription[C]) Target() string {
	return s.target
}

func (s *Subscription[C]) Context() C {
	return s.context
}

func (s *Subscription[C]) Application() *Application[C] {
	return s.application
}

func (s *Subscription[C]) Cursor() (string, bool) {
	return s.cursor, s.hasCursor
}

func (s *Subscription[C]) MaxAgeMs() (uint64, bool) {
	if s.maxAgeMs == nil {
		return 0, false
	}
	return *s.maxAgeMs, true
}

type derivedFlags struct {
	input    bool
	output   bool
	failures bool
	state    bool
	payload  bool
}

type derivedTypeSlots struct {
	input    map[string]map[string]any
	output   map[string]map[string]any
	failures map[string]map[string]any
	state    map[string]map[string]any
	payload  map[string]map[string]any
}

func (d derivedTypeSlots) mergeInto(merge func(map[string]map[string]any)) {
	for _, slot := range []map[string]map[string]any{d.input, d.output, d.failures, d.state, d.payload} {
		if len(slot) > 0 {
			merge(slot)
		}
	}
}

type erasedRun[C any] func(ctx context.Context, input any, context C, target string, app *Application[C], attachments *CallAttachments, keep func(any) bool) (outcome Outcome, decodeErr string, defect *Defect)

type erasedSubscribe[C any] func(ctx context.Context, input any, sub *Subscription[C]) (eventSource, *CallFailure)

type CapabilityDefinition[C any] struct {
	access                any
	id                    string
	description           string
	audience              []string
	inputPropertyAudience map[string][]string
	readOnly              bool
	destructive           *bool
	idempotent            *bool
	finishAfterCancel     bool
	input                 map[string]any
	output                map[string]any
	failures              map[string]map[string]any
	types                 derivedTypeSlots
	problems              []string
	availability          func(C) *Watcher[Availability]
	stateSchema           map[string]any
	stateSource           func(C) stateSource
	derived               derivedFlags
	inputType             reflect.Type
	run                   erasedRun[C]
	forward               func(C) Provider
	views                 map[string]OutputView
}

func (d *CapabilityDefinition[C]) ID() string {
	return d.id
}

func (d *CapabilityDefinition[C]) HasInput() bool {
	return d.input != nil
}

func (d *CapabilityDefinition[C]) AliasOf() (string, string) {
	return "capability", d.id
}

func (d *CapabilityDefinition[C]) Forward(provider func(C) Provider) *CapabilityDefinition[C] {
	copied := *d
	copied.run = nil
	copied.forward = provider
	copied.availability = nil
	return &copied
}

type Capability[C, I, O, F any] struct {
	def CapabilityDefinition[C]
}

func NewCapability[C, I, O, F any](id, description string) *Capability[C, I, O, F] {
	cap := &Capability[C, I, O, F]{
		def: CapabilityDefinition[C]{
			id:          id,
			description: description,
			failures:    map[string]map[string]any{},
		},
	}
	inType := reflect.TypeFor[I]()
	if !isNoInputType(inType) {
		s, defs := SchemaOf[I]()
		cap.def.input = s
		cap.def.types.input = defs
		cap.def.derived.input = true
	}
	outType := reflect.TypeFor[O]()
	if !isNoOutputType(outType) {
		s, defs := SchemaOf[O]()
		cap.def.output = s
		cap.def.types.output = defs
		cap.def.derived.output = true
	}
	failType := reflect.TypeFor[F]()
	if !isNoFailureType(failType) && failType.Kind() == reflect.Struct {
		val := reflect.New(failType).Elem().Interface()
		if tagged, ok := val.(Failure); ok && tagged.FailureTag() != "" {
			cap.addReflectedFailure(failType, tagged.FailureTag())
		}
	}
	return cap
}

func (c *Capability[C, I, O, F]) addReflectedFailure(t reflect.Type, tag string) {
	s, defs := SchemaOfType(t)
	delete(s, "title")
	c.def.failures[tag] = s
	if c.def.types.failures == nil {
		c.def.types.failures = map[string]map[string]any{}
	}
	for name, def := range defs {
		if existing, ok := c.def.types.failures[name]; ok && !JSONEqual(existing, def) {
			c.def.problems = append(c.def.problems, fmt.Sprintf("the type %s has two different schemas", name))
		}
		c.def.types.failures[name] = def
	}
	c.def.derived.failures = true
}

func (c *Capability[C, I, O, F]) AliasOf() (string, string) {
	return "capability", c.def.id
}

func (c *Capability[C, I, O, F]) Access(access any) *Capability[C, I, O, F] {
	c.def.access = access
	return c
}

func (c *Capability[C, I, O, F]) Audience(targets ...string) *Capability[C, I, O, F] {
	c.def.audience = append([]string{}, targets...)
	return c
}

func (c *Capability[C, I, O, F]) InputPropertyAudience(field string, targets ...string) *Capability[C, I, O, F] {
	if c.def.inputPropertyAudience == nil {
		c.def.inputPropertyAudience = map[string][]string{}
	}
	c.def.inputPropertyAudience[field] = slices.Clone(targets)
	return c
}

func (c *Capability[C, I, O, F]) ReadOnly() *Capability[C, I, O, F] {
	c.def.readOnly = true
	return c
}

func (c *Capability[C, I, O, F]) Destructive(v bool) *Capability[C, I, O, F] {
	c.def.destructive = &v
	return c
}

func (c *Capability[C, I, O, F]) Idempotent(v bool) *Capability[C, I, O, F] {
	c.def.idempotent = &v
	return c
}

func (c *Capability[C, I, O, F]) FinishAfterCancel() *Capability[C, I, O, F] {
	c.def.finishAfterCancel = true
	return c
}

func (c *Capability[C, I, O, F]) Availability(source func(C) *Watcher[Availability]) *Capability[C, I, O, F] {
	c.def.availability = source
	return c
}

func (c *Capability[C, I, O, F]) InputSchema(schema map[string]any) *Capability[C, I, O, F] {
	c.def.input = DeepCopyMap(schema)
	c.def.types.input = nil
	c.def.derived.input = false
	return c
}

func (c *Capability[C, I, O, F]) OutputSchema(schema map[string]any) *Capability[C, I, O, F] {
	c.def.output = DeepCopyMap(schema)
	c.def.types.output = nil
	c.def.derived.output = false
	return c
}

func (c *Capability[C, I, O, F]) Views(views map[string]OutputView) *Capability[C, I, O, F] {
	c.def.views = views
	return c
}

func (c *Capability[C, I, O, F]) Failures(variants ...Failure) *Capability[C, I, O, F] {
	c.def.failures = map[string]map[string]any{}
	c.def.types.failures = nil
	for _, v := range variants {
		t := reflect.TypeOf(v)
		for t.Kind() == reflect.Pointer {
			t = t.Elem()
		}
		c.addReflectedFailure(t, v.FailureTag())
	}
	return c
}

func (c *Capability[C, I, O, F]) FailureSchemas(schemas map[string]map[string]any) *Capability[C, I, O, F] {
	c.def.failures = make(map[string]map[string]any, len(schemas))
	for tag, s := range schemas {
		c.def.failures[tag] = DeepCopyMap(s)
	}
	c.def.types.failures = nil
	c.def.derived.failures = false
	return c
}

func (c *Capability[C, I, O, F]) DeclaredState(schema map[string]any) *Capability[C, I, O, F] {
	c.def.stateSchema = DeepCopyMap(schema)
	c.def.stateSource = nil
	c.def.types.state = nil
	c.def.derived.state = false
	return c
}

func WithState[C, I, O, F, S any](c *Capability[C, I, O, F], source func(C) *Watcher[S]) *Capability[C, I, O, F] {
	s, defs := SchemaOf[S]()
	c.def.types.state = defs
	c.def.stateSchema = s
	c.def.stateSource = func(ctx C) stateSource {
		return &watchStateSource[S]{watcher: source(ctx)}
	}
	c.def.derived.state = true
	return c
}

func WithStateSchema[C, I, O, F, S any](c *Capability[C, I, O, F], schema map[string]any, source func(C) *Watcher[S]) *Capability[C, I, O, F] {
	c.def.stateSchema = DeepCopyMap(schema)
	c.def.stateSource = func(ctx C) stateSource {
		return &watchStateSource[S]{watcher: source(ctx)}
	}
	c.def.types.state = nil
	c.def.derived.state = false
	return c
}

func WithStateSource[C, I, O, F, S any](c *Capability[C, I, O, F], source func(C) *Watcher[S]) *Capability[C, I, O, F] {
	if c.def.stateSchema == nil {
		c.def.problems = append(c.def.problems, fmt.Sprintf("%s has a state source and no state schema", c.def.id))
		return c
	}
	c.def.stateSource = func(ctx C) stateSource {
		return &watchStateSource[S]{watcher: source(ctx)}
	}
	return c
}

func (c *Capability[C, I, O, F]) Run(fn func(ctx context.Context, input I, call *Call[C, F]) (O, error)) *CapabilityDefinition[C] {
	def := c.def
	inType := reflect.TypeFor[I]()
	def.inputType = inType
	hasNoInput := isNoInputType(inType)
	hasNoOutput := isNoOutputType(reflect.TypeFor[O]())
	encodeOutput := jsonConverter[O]()

	def.run = func(ctx context.Context, rawInput any, appCtx C, target string, app *Application[C], attachments *CallAttachments, keep func(any) bool) (Outcome, string, *Defect) {
		var typedInput I
		if value, ok := rawInput.(I); ok && inType.Kind() == reflect.Struct {
			typedInput = value
		} else if !hasNoInput {
			if err := Decode(rawInput, &typedInput); err != nil {
				return Outcome{}, err.Error(), nil
			}
		}
		call := &Call[C, F]{
			context:     appCtx,
			target:      target,
			application: app,
			attachments: attachments,
		}
		out, err := fn(ctx, typedInput, call)
		if err != nil && !verdict.IsNegative(err) {
			var cf *CallFailure
			if errors.As(err, &cf) {
				copied := *cf
				return CallFailureOutcome(&copied), "", nil
			}
			var fe *failureError
			if errors.As(err, &fe) {
				rawFailure, mErr := failureToJSONValue(fe.value)
				if mErr != nil {
					d := Defect{Err: mErr}
					return Outcome{}, "", &d
				}
				return FailureOutcome(rawFailure), "", nil
			}
			var d Defect
			if errors.As(err, &d) {
				return Outcome{}, "", &d
			}
			d = Defect{Err: err}
			return Outcome{}, "", &d
		}
		result := Outcome{Kind: OutcomeValue, Negative: verdict.IsNegative(err)}
		if !hasNoOutput {
			if keep != nil && keep(out) {
				result.Value = out
				return result, "", nil
			}
			rawOut, mErr := encodeOutput(out)
			if mErr != nil {
				d := Defect{Err: mErr}
				return Outcome{}, "", &d
			}
			result.Value = rawOut
		}
		return result, "", nil
	}
	return &def
}

func (c *Capability[C, I, O, F]) Forward(provider func(C) Provider) *CapabilityDefinition[C] {
	def := c.def
	def.forward = provider
	def.availability = nil
	return &def
}

func (c *Capability[C, I, O, F]) declaration() CapabilityDefinition[C] {
	return c.def
}

type EventDefinition[C any] struct {
	access      any
	id          string
	description string
	audience    []string
	input       map[string]any
	payload     map[string]any
	types       derivedTypeSlots
	problems    []string
	derived     derivedFlags
	subscribe   erasedSubscribe[C]
}

func (d *EventDefinition[C]) ID() string {
	return d.id
}

func (d *EventDefinition[C]) HasInput() bool {
	return d.input != nil
}

func (d *EventDefinition[C]) AliasOf() (string, string) {
	return "event", d.id
}

func (d *EventDefinition[C]) Forward(provider func(C) Provider) *EventDefinition[C] {
	copied := *d
	copied.subscribe = forwardedSubscribe(d.id, d.input != nil, provider)
	return &copied
}

type Event[C, I, P any] struct {
	def EventDefinition[C]
}

func NewEvent[C, I, P any](id, description string) *Event[C, I, P] {
	ev := &Event[C, I, P]{
		def: EventDefinition[C]{
			id:          id,
			description: description,
		},
	}
	inType := reflect.TypeFor[I]()
	if !isNoInputType(inType) {
		s, defs := SchemaOf[I]()
		ev.def.input = s
		ev.def.types.input = defs
		ev.def.derived.input = true
	}
	payloadType := reflect.TypeFor[P]()
	if !isNoPayloadType(payloadType) {
		s, defs := SchemaOf[P]()
		ev.def.payload = s
		ev.def.types.payload = defs
		ev.def.derived.payload = true
	}
	return ev
}

func (e *Event[C, I, P]) AliasOf() (string, string) {
	return "event", e.def.id
}

func (e *Event[C, I, P]) Access(access any) *Event[C, I, P] {
	e.def.access = access
	return e
}

func (e *Event[C, I, P]) Audience(targets ...string) *Event[C, I, P] {
	e.def.audience = append([]string{}, targets...)
	return e
}

func (e *Event[C, I, P]) InputSchema(schema map[string]any) *Event[C, I, P] {
	e.def.input = DeepCopyMap(schema)
	e.def.types.input = nil
	e.def.derived.input = false
	return e
}

func (e *Event[C, I, P]) PayloadSchema(schema map[string]any) *Event[C, I, P] {
	e.def.payload = DeepCopyMap(schema)
	e.def.types.payload = nil
	e.def.derived.payload = false
	return e
}

func (e *Event[C, I, P]) Subscribe(fn func(ctx context.Context, input I, sub *Subscription[C], emit func(Emitted[P]) error) error) *EventDefinition[C] {
	return e.TrySubscribe(func(_ context.Context, input I, sub *Subscription[C]) (func(context.Context, func(Emitted[P]) error) error, error) {
		return func(runCtx context.Context, emit func(Emitted[P]) error) error {
			return fn(runCtx, input, sub, emit)
		}, nil
	})
}

func (e *Event[C, I, P]) TrySubscribe(fn func(ctx context.Context, input I, sub *Subscription[C]) (func(context.Context, func(Emitted[P]) error) error, error)) *EventDefinition[C] {
	def := e.def
	inType := reflect.TypeFor[I]()
	hasNoInput := isNoInputType(inType)
	encodePayload := jsonConverter[P]()
	var snapshots sync.Pool

	def.subscribe = func(ctx context.Context, rawInput any, sub *Subscription[C]) (eventSource, *CallFailure) {
		var typedInput I
		if !hasNoInput {
			if err := Decode(rawInput, &typedInput); err != nil {
				return eventSource{}, NewCallFailure(KindInvalidInput, err.Error())
			}
		}
		runner, err := fn(ctx, typedInput, sub)
		if err != nil {
			var cf *CallFailure
			if errors.As(err, &cf) {
				copied := *cf
				return eventSource{}, &copied
			}
			return eventSource{}, NewCallFailure(KindInternal, eventInternalMessage)
		}
		encode := encodePayload
		var storage *snapshotStorage[P]
		var release func()
		if sub.supports != nil && sub.supports(reflect.TypeFor[P]()) {
			storage = &snapshotStorage[P]{}
			if sub.pooled {
				storage.pool = &snapshots
				release = storage.release
			}
			encode = storage.snapshotPayload()
		}
		return eventSource{
			release: release,
			ready: func(runCtx context.Context, emit func(erasedEmitted) error) error {
				return runner(runCtx, func(em Emitted[P]) error {
					if storage != nil {
						storage.mu.Lock()
						if storage.closed {
							storage.mu.Unlock()
							return context.Canceled
						}
						raw, mErr := encode(em.Data)
						if mErr != nil {
							storage.mu.Unlock()
							return mErr
						}
						err := emit(erasedEmitted{
							data:      raw,
							eventID:   em.EventIDVal,
							timestamp: em.TimestampVal,
							cursor:    em.CursorVal,
							truncated: em.TruncatedVal,
						})
						storage.mu.Unlock()
						return err
					}
					raw, mErr := encode(em.Data)
					if mErr != nil {
						return mErr
					}
					return emit(erasedEmitted{
						data:      raw,
						eventID:   em.EventIDVal,
						timestamp: em.TimestampVal,
						cursor:    em.CursorVal,
						truncated: em.TruncatedVal,
					})
				})
			},
		}, nil
	}
	return &def
}

func (e *Event[C, I, P]) Forward(provider func(C) Provider) *EventDefinition[C] {
	def := e.def
	def.subscribe = forwardedSubscribe(def.id, def.input != nil, provider)
	return &def
}

func (e *Event[C, I, P]) declaration() EventDefinition[C] {
	return e.def
}

func forwardedSubscribe[C any](id string, hasInput bool, provider func(C) Provider) erasedSubscribe[C] {
	return func(_ context.Context, rawInput any, sub *Subscription[C]) (eventSource, *CallFailure) {
		input := rawInput
		if !hasInput {
			input = map[string]any{}
		}
		p := provider(sub.Context())
		opts := SubscribeOptions{}
		if cursor, ok := sub.Cursor(); ok {
			opts.Cursor = cursor
		}
		if maxAge, ok := sub.MaxAgeMs(); ok {
			f := float64(maxAge)
			opts.MaxAgeMs = &f
		}
		return eventSource{
			forwarded: func(ctx context.Context) (*Occurrences, *CallFailure) {
				return p.Subscribe(ctx, id, input, opts)
			},
		}, nil
	}
}

type Declarations[C any] struct {
	capabilities []CapabilityDefinition[C]
	events       []EventDefinition[C]
}

func NewDeclarations[C any]() *Declarations[C] {
	return &Declarations[C]{}
}

func AddCapabilityDeclaration[C, I, O, F any](d *Declarations[C], cap *Capability[C, I, O, F]) *Declarations[C] {
	d.capabilities = append(d.capabilities, cap.declaration())
	return d
}

func AddEventDeclaration[C, I, P any](d *Declarations[C], ev *Event[C, I, P]) *Declarations[C] {
	d.events = append(d.events, ev.declaration())
	return d
}

type CLIAliasesOption interface {
	IntoCLIOptions() (map[string]any, []string)
}

type namedTarget struct {
	name   string
	target Target
}

type namedCLIAliases struct {
	target  string
	aliases CLIAliasesOption
}

type App[C any] struct {
	auth         authorization[C]
	title        string
	description  string
	targets      []namedTarget
	cliAliases   []namedCLIAliases
	types        map[string]map[string]any
	capabilities []*CapabilityDefinition[C]
	events       []*EventDefinition[C]
	skills       []Skill
	onDefect     func(id string, defect Defect)
}

func NewApp[C any]() *App[C] {
	return &App[C]{
		types: map[string]map[string]any{},
	}
}

func (a *App[C]) Title(title string) *App[C] {
	a.title = title
	return a
}

func (a *App[C]) Description(description string) *App[C] {
	a.description = description
	return a
}

func (a *App[C]) Target(name string, surfaces ...string) *App[C] {
	a.targets = append(a.targets, namedTarget{
		name:   name,
		target: Target{Surfaces: append([]string{}, surfaces...)},
	})
	return a
}

func (a *App[C]) TargetWith(name string, target Target) *App[C] {
	a.targets = append(a.targets, namedTarget{name: name, target: target})
	return a
}

func (a *App[C]) CLIAliases(target string, aliases CLIAliasesOption) *App[C] {
	a.cliAliases = append(a.cliAliases, namedCLIAliases{target: target, aliases: aliases})
	return a
}

func (a *App[C]) Type(name string, schema map[string]any) *App[C] {
	a.types[name] = DeepCopyMap(schema)
	return a
}

func (a *App[C]) Capability(cap *CapabilityDefinition[C]) *App[C] {
	a.capabilities = append(a.capabilities, cap)
	return a
}

func (a *App[C]) Event(ev *EventDefinition[C]) *App[C] {
	a.events = append(a.events, ev)
	return a
}

func (a *App[C]) Skill(skill Skill) *App[C] {
	a.skills = append(a.skills, skill)
	return a
}

func (a *App[C]) ForwardRest(decls *Declarations[C], provider func(C) Provider) *App[C] {
	for _, cap := range decls.capabilities {
		if !a.has(cap.id) {
			copied := cap
			a.capabilities = append(a.capabilities, copied.Forward(provider))
		}
	}
	for _, ev := range decls.events {
		if !a.has(ev.id) {
			copied := ev
			a.events = append(a.events, copied.Forward(provider))
		}
	}
	return a
}

func (a *App[C]) has(id string) bool {
	for _, c := range a.capabilities {
		if c.id == id {
			return true
		}
	}
	for _, e := range a.events {
		if e.id == id {
			return true
		}
	}
	return false
}

func (a *App[C]) OnDefect(fn func(id string, defect Defect)) *App[C] {
	a.onDefect = fn
	return a
}

type BuildError struct {
	Problems []string
}

func (e *BuildError) Error() string {
	return fmt.Sprintf("the application does not conform: %v", e.Problems)
}

type servedCapability[C any] struct {
	definition      *CapabilityDefinition[C]
	inputProperties map[string]any
	input           *Validator
	output          *Validator
	failures        map[string]*failureValidator
}

type servedEvent[C any] struct {
	definition *EventDefinition[C]
	input      *Validator
	payload    *Validator
}

type sessionTemplate[C any] struct {
	capabilities  map[string]*servedInSession[C]
	events        map[string]*servedEvent[C]
	capabilityIDs []string
	eventIDs      []string
	dynamicAvail  bool
}

type Application[C any] struct {
	auth             authorization[C]
	catalog          map[string]any
	canonicalText    string
	targetCatalogs   map[string]map[string]any
	sessionTemplates map[string]*sessionTemplate[C]
	capabilities     []*servedCapability[C]
	events           []*servedEvent[C]
	targetSkills     map[string][]string
	givenSkills      map[string]Skill
	onDefect         func(id string, defect Defect)
}

func (a *Application[C]) Catalog() map[string]any {
	return DeepCopyMap(a.catalog)
}

func (a *Application[C]) RenderCatalog() string {
	return a.canonicalText
}

func (a *Application[C]) TargetCatalog(target string) map[string]any {
	if c, ok := a.targetCatalogs[target]; ok {
		return DeepCopyMap(c)
	}
	return TargetCatalog(a.catalog, target)
}

func (a *Application[C]) CanDropResult(target, id string) bool {
	if tmpl, ok := a.sessionTemplates[target]; ok {
		served := tmpl.capabilities[id]
		return served != nil && served.capability.definition.forward == nil && !served.capability.definition.finishAfterCancel
	}
	return false
}

func (a *Application[C]) TargetCapabilityIDs(target string) []string {
	var ids []string
	for _, c := range a.capabilities {
		if slices.Contains(c.definition.audience, target) {
			ids = append(ids, c.definition.id)
		}
	}
	return ids
}

func (a *Application[C]) TargetEventIDs(target string) []string {
	var ids []string
	for _, e := range a.events {
		if slices.Contains(e.definition.audience, target) {
			ids = append(ids, e.definition.id)
		}
	}
	return ids
}

func (a *Application[C]) Description() string {
	desc, _ := a.catalog["description"].(string)
	return desc
}

func (a *Application[C]) ResolveSkills(target string) ([]*ServedSkill, error) {
	names := a.targetSkills[target]
	if len(names) == 0 {
		return nil, nil
	}
	list := make([]*ServedSkill, 0, len(names))
	for _, name := range names {
		var found *Skill
		if skill, ok := a.givenSkills[name]; ok {
			found = &skill
		}
		served, problem := buildServedSkill(name, found)
		if problem != "" {
			return nil, fmt.Errorf("the skill %s of the target %s: %s", name, target, problem)
		}
		list = append(list, served)
	}
	return list, nil
}

func (a *Application[C]) defect(id string, defect Defect) {
	if a.onDefect != nil {
		a.onDefect(id, defect)
	}
}

func (a *App[C]) Build() (*Application[C], error) {
	var problems []string
	types := make(map[string]map[string]any, len(a.types))
	for k, v := range a.types {
		types[k] = DeepCopyMap(v)
	}
	mergeTypes := func(more map[string]map[string]any) {
		for name, s := range more {
			if existing, ok := types[name]; ok && !JSONEqual(existing, s) {
				problems = append(problems, fmt.Sprintf("the type %s has two different schemas", name))
			} else {
				types[name] = DeepCopyMap(s)
			}
		}
	}

	caps := make([]*CapabilityDefinition[C], len(a.capabilities))
	for i, c := range a.capabilities {
		copied := *c
		copied.input = DeepCopyMap(c.input)
		copied.inputPropertyAudience = maps.Clone(c.inputPropertyAudience)
		copied.output = DeepCopyMap(c.output)
		copied.stateSchema = DeepCopyMap(c.stateSchema)
		copied.failures = make(map[string]map[string]any, len(c.failures))
		for tag, s := range c.failures {
			copied.failures[tag] = DeepCopyMap(s)
		}
		caps[i] = &copied
		problems = append(problems, c.problems...)
		c.types.mergeInto(mergeTypes)
	}

	evs := make([]*EventDefinition[C], len(a.events))
	for i, e := range a.events {
		copied := *e
		copied.input = DeepCopyMap(e.input)
		copied.payload = DeepCopyMap(e.payload)
		evs[i] = &copied
		problems = append(problems, e.problems...)
		e.types.mergeInto(mergeTypes)
	}

	shareTypes(caps, evs, types)

	targets := make([]namedTarget, len(a.targets))
	for i, t := range a.targets {
		targets[i] = namedTarget{
			name: t.name,
			target: Target{
				Surfaces:    append([]string{}, t.target.Surfaces...),
				Description: t.target.Description,
				Options:     DeepCopyMap(t.target.Options),
			},
		}
	}

	for _, entry := range a.cliAliases {
		idx := -1
		for i := range targets {
			if targets[i].name == entry.target {
				idx = i
				break
			}
		}
		if idx == -1 {
			problems = append(problems, fmt.Sprintf("the aliases of the command line are for the target %s, which is not a target of the application", entry.target))
			continue
		}
		opts := targets[idx].target.Options
		if opts == nil {
			opts = map[string]any{}
		}
		var existingCLI map[string]any
		if existing, exists := opts["cli"]; exists {
			m, isMap := existing.(map[string]any)
			_, hasAliases := m["aliases"]
			_, hasDefault := m["default"]
			if !isMap || hasAliases || hasDefault {
				problems = append(problems, fmt.Sprintf("target %s: give the aliases with App.CLIAliases or in options.cli, not in both", entry.target))
			} else {
				existingCLI = m
			}
		}
		cliOpts, aliasProblems := entry.aliases.IntoCLIOptions()
		if len(aliasProblems) > 0 {
			for _, p := range aliasProblems {
				problems = append(problems, fmt.Sprintf("target %s: %s", entry.target, p))
			}
		} else if existingCLI != nil {
			for k, v := range cliOpts {
				existingCLI[k] = v
			}
		} else {
			opts["cli"] = cliOpts
		}
		targets[idx].target.Options = opts
	}

	targetSkillNames, givenSkills := collectTargetSkills(targets, a.skills, &problems)

	doc := catalog.New(a.title, a.description)
	if a.auth.names != nil {
		doc.Scopes(a.auth.names...)
	}
	for _, t := range targets {
		doc.Target(t.name, t.target)
	}
	typeNames := make([]string, 0, len(types))
	for name := range types {
		typeNames = append(typeNames, name)
	}
	slices.Sort(typeNames)
	for _, name := range typeNames {
		doc.Type(name, types[name])
	}
	for _, c := range caps {
		failures := make(map[string]catalog.Schema, len(c.failures))
		for tag, s := range c.failures {
			failures[tag] = s
		}
		doc.Capability(c.id, catalog.Capability{
			Description:           c.description,
			Audience:              c.audience,
			InputPropertyAudience: c.inputPropertyAudience,
			Access:                c.access,
			Input:                 c.input,
			Output:                c.output,
			Failures:              failures,
			ReadOnly:              c.readOnly,
			Destructive:           c.destructive,
			Idempotent:            c.idempotent,
			State:                 c.stateSchema,
			Views:                 c.views,
		})
	}
	for _, e := range evs {
		doc.Event(e.id, catalog.Event{
			Description: e.description,
			Audience:    e.audience,
			Access:      e.access,
			Input:       e.input,
			Payload:     e.payload,
		})
	}

	catalogProblems := doc.Validate()
	problems = append(problems, catalogProblems...)

	var canonicalText string
	var catalogJSON map[string]any
	if len(catalogProblems) == 0 {
		var err error
		canonicalText, err = doc.Render()
		if err != nil {
			problems = append(problems, err.Error())
		} else if err := json.Unmarshal([]byte(canonicalText), &catalogJSON); err != nil {
			problems = append(problems, err.Error())
		}
	}

	validator := func(what string, schema map[string]any, result bool) *Validator {
		if schema == nil {
			return nil
		}
		v, err := buildValidator(schema, types, result)
		if err != nil {
			problems = append(problems, fmt.Sprintf("%s is not a valid JSON Schema: %s", what, err.Error()))
			return nil
		}
		return v
	}

	servedCaps := make([]*servedCapability[C], 0, len(caps))
	for _, def := range caps {
		inVal := validator("the input schema of "+def.id, def.input, true)
		outVal := validator("the output schema of "+def.id, def.output, true)
		failVals := make(map[string]*failureValidator, len(def.failures))
		for tag, s := range def.failures {
			if v := validator(fmt.Sprintf("the failure %s of %s", tag, def.id), s, false); v != nil {
				failVals[tag] = &failureValidator{
					validator:   v,
					declaresTag: schemaDeclaresTag(s, types),
				}
			}
		}
		properties, _ := Resolve(def.input, types)["properties"].(map[string]any)
		servedCaps = append(servedCaps, &servedCapability[C]{
			inputProperties: properties,
			definition:      def,
			input:           inVal,
			output:          outVal,
			failures:        failVals,
		})
	}

	servedEvs := make([]*servedEvent[C], 0, len(evs))
	for _, def := range evs {
		inVal := validator("the input schema of "+def.id, def.input, false)
		payloadVal := validator("the payload schema of "+def.id, def.payload, true)
		servedEvs = append(servedEvs, &servedEvent[C]{
			definition: def,
			input:      inVal,
			payload:    payloadVal,
		})
	}

	if len(problems) > 0 {
		return nil, &BuildError{Problems: problems}
	}

	targetCatalogs := make(map[string]map[string]any, len(targets))
	sessionTemplates := make(map[string]*sessionTemplate[C], len(targets))
	for _, t := range targets {
		targetCatalogs[t.name] = TargetCatalog(catalogJSON, t.name)
		tmpl := &sessionTemplate[C]{
			capabilities: map[string]*servedInSession[C]{},
			events:       map[string]*servedEvent[C]{},
		}
		for _, cap := range servedCaps {
			if !audienceContains(cap.definition.audience, t.name) {
				continue
			}
			if cap.definition.availability != nil {
				tmpl.dynamicAvail = true
			}
			tmpl.capabilityIDs = append(tmpl.capabilityIDs, cap.definition.id)
			tmpl.capabilities[cap.definition.id] = &servedInSession[C]{
				capability:   cap,
				hiddenFields: hiddenInputFields(cap.definition.inputPropertyAudience, t.name),
			}
		}
		for _, ev := range servedEvs {
			if !audienceContains(ev.definition.audience, t.name) {
				continue
			}
			tmpl.eventIDs = append(tmpl.eventIDs, ev.definition.id)
			tmpl.events[ev.definition.id] = ev
		}
		sessionTemplates[t.name] = tmpl
	}

	onDefect := a.onDefect
	if onDefect == nil {
		onDefect = func(id string, defect Defect) {
			fmt.Fprintf(os.Stderr, "A capability or an event failed with a defect: %s: %s\n", id, defect.Error())
		}
	}

	return &Application[C]{
		auth:             a.auth,
		catalog:          catalogJSON,
		canonicalText:    canonicalText,
		targetCatalogs:   targetCatalogs,
		sessionTemplates: sessionTemplates,
		capabilities:     servedCaps,
		events:           servedEvs,
		targetSkills:     targetSkillNames,
		givenSkills:      givenSkills,
		onDefect:         onDefect,
	}, nil
}

func collectTargetSkills(targets []namedTarget, given []Skill, problems *[]string) (map[string][]string, map[string]Skill) {
	givenMap := make(map[string]Skill, len(given))
	for _, s := range given {
		if _, exists := givenMap[s.Name]; exists {
			*problems = append(*problems, fmt.Sprintf("the skill %s is given two times", s.Name))
			continue
		}
		givenMap[s.Name] = s
	}
	byTarget := make(map[string][]string, len(targets))
	for _, t := range targets {
		byTarget[t.name] = targetSkills(t.name, t.target.Surfaces, t.target.Options, problems)
	}
	return byTarget, givenMap
}

type derivedSchemaRef struct {
	failureTag string
	hasTag     bool
	get        func() map[string]any
	set        func(map[string]any)
}

func collectDerivedSchemas[C any](caps []*CapabilityDefinition[C], evs []*EventDefinition[C]) []derivedSchemaRef {
	var refs []derivedSchemaRef
	for _, c := range caps {
		cap := c
		if cap.derived.input && cap.input != nil {
			refs = append(refs, derivedSchemaRef{
				get: func() map[string]any { return cap.input },
				set: func(v map[string]any) { cap.input = v },
			})
		}
		if cap.derived.output && cap.output != nil {
			refs = append(refs, derivedSchemaRef{
				get: func() map[string]any { return cap.output },
				set: func(v map[string]any) { cap.output = v },
			})
		}
		if cap.derived.state && cap.stateSchema != nil {
			refs = append(refs, derivedSchemaRef{
				get: func() map[string]any { return cap.stateSchema },
				set: func(v map[string]any) { cap.stateSchema = v },
			})
		}
		if cap.derived.failures {
			tags := make([]string, 0, len(cap.failures))
			for tag := range cap.failures {
				tags = append(tags, tag)
			}
			slices.Sort(tags)
			for _, tag := range tags {
				t := tag
				refs = append(refs, derivedSchemaRef{
					failureTag: t,
					hasTag:     true,
					get:        func() map[string]any { return cap.failures[t] },
					set:        func(v map[string]any) { cap.failures[t] = v },
				})
			}
		}
	}
	for _, e := range evs {
		ev := e
		if ev.derived.input && ev.input != nil {
			refs = append(refs, derivedSchemaRef{
				get: func() map[string]any { return ev.input },
				set: func(v map[string]any) { ev.input = v },
			})
		}
		if ev.derived.payload && ev.payload != nil {
			refs = append(refs, derivedSchemaRef{
				get: func() map[string]any { return ev.payload },
				set: func(v map[string]any) { ev.payload = v },
			})
		}
	}
	return refs
}

func shareTypes[C any](caps []*CapabilityDefinition[C], evs []*EventDefinition[C], types map[string]map[string]any) {
	type candidate struct {
		name   string
		schema map[string]any
		count  int
	}
	var candidates []candidate
	note := func(name string, schema map[string]any) {
		for i := range candidates {
			if candidates[i].name == name && JSONEqual(candidates[i].schema, schema) {
				candidates[i].count++
				return
			}
		}
		candidates = append(candidates, candidate{name: name, schema: DeepCopyMap(schema), count: 1})
	}

	refs := collectDerivedSchemas(caps, evs)
	for _, ref := range refs {
		s := ref.get()
		if ref.hasTag {
			note(ref.failureTag, s)
		} else if title, ok := s["title"].(string); ok {
			note(title, s)
		}
	}

	var shared []candidate
	for _, cand := range candidates {
		stored := DeepCopyMap(cand.schema)
		delete(stored, "title")
		if cand.count >= 2 && isTypeName(cand.name) {
			if existing, exists := types[cand.name]; !exists || JSONEqual(existing, stored) {
				shared = append(shared, cand)
			}
		}
	}

	for _, cand := range shared {
		stored := DeepCopyMap(cand.schema)
		delete(stored, "title")
		types[cand.name] = stored
	}

	for _, ref := range refs {
		current := ref.get()
		for _, cand := range shared {
			if JSONEqual(cand.schema, current) {
				ref.set(map[string]any{"$ref": "#/$defs/" + cand.name})
				break
			}
		}
	}
}

type snapshotField struct {
	offset uintptr
	kind   reflect.Kind
	index  int
}

const snapshotChunk = 32

type snapshotStorage[P any] struct {
	mu     sync.Mutex
	closed bool
	pool   *sync.Pool
	blocks [DefaultBufferLimit / snapshotChunk]*[snapshotChunk]P
	count  int
}

func (s *snapshotStorage[P]) release() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closed = true
	for _, block := range s.blocks[:s.count] {
		clear(block[:])
		s.pool.Put(block)
	}
	clear(s.blocks[:])
	s.count = 0
}

func (s *snapshotStorage[P]) snapshotPayload() func(P) (any, error) {
	t := reflect.TypeFor[P]()
	var fields []snapshotField
	for i := range t.NumField() {
		sf := t.Field(i)
		if sf.Type.Kind() == reflect.Pointer {
			fields = append(fields, snapshotField{
				offset: sf.Offset,
				kind:   sf.Type.Elem().Kind(),
				index:  i,
			})
		}
	}
	const chunk = snapshotChunk
	var values []P
	var int64s []int64
	var ints []int
	var float64s []float64
	var bools []bool
	var strings []string
	return func(value P) (any, error) {
		if len(values) == 0 {
			if s.pool != nil && s.count < len(s.blocks) {
				block, _ := s.pool.Get().(*[chunk]P)
				if block == nil {
					block = new([chunk]P)
				}
				s.blocks[s.count] = block
				s.count++
				values = block[:]
			} else {
				if s.pool != nil {
					clear(s.blocks[:])
					s.pool = nil
					s.count = 0
				}
				values = make([]P, chunk)
			}
		}
		dst := &values[0]
		values = values[1:]
		*dst = value
		if len(fields) == 0 {
			return dst, nil
		}
		base := unsafe.Pointer(dst)
		for _, f := range fields {
			slot := unsafe.Add(base, f.offset)
			ptr := *(*unsafe.Pointer)(slot)
			if ptr == nil {
				continue
			}
			switch f.kind {
			case reflect.Int64:
				if len(int64s) == 0 {
					int64s = make([]int64, chunk)
				}
				p := &int64s[0]
				int64s = int64s[1:]
				*p = *(*int64)(ptr)
				*(**int64)(slot) = p
			case reflect.Int:
				if len(ints) == 0 {
					ints = make([]int, chunk)
				}
				p := &ints[0]
				ints = ints[1:]
				*p = *(*int)(ptr)
				*(**int)(slot) = p
			case reflect.Float64:
				if len(float64s) == 0 {
					float64s = make([]float64, chunk)
				}
				p := &float64s[0]
				float64s = float64s[1:]
				*p = *(*float64)(ptr)
				*(**float64)(slot) = p
			case reflect.Bool:
				if len(bools) == 0 {
					bools = make([]bool, chunk)
				}
				p := &bools[0]
				bools = bools[1:]
				*p = *(*bool)(ptr)
				*(**bool)(slot) = p
			case reflect.String:
				if len(strings) == 0 {
					strings = make([]string, chunk)
				}
				p := &strings[0]
				strings = strings[1:]
				*p = *(*string)(ptr)
				*(**string)(slot) = p
			default:
				rv := reflect.ValueOf(dst).Elem().Field(f.index)
				cp := reflect.New(rv.Type().Elem())
				cp.Elem().Set(rv.Elem())
				rv.Set(cp)
			}
		}
		return dst, nil
	}
}
