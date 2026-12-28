package corews

// ToolSpec describes a capability offered by this connection for one turn.
// The host validates each invocation against the same schema and live grant.
type ToolSpec struct {
	Name        string     `json:"name"`
	Description string     `json:"description"`
	Parameters  ToolSchema `json:"parameters"`
}
type ToolSchema struct {
	Type       string               `json:"type"`
	Properties map[string]ToolField `json:"properties"`
	Required   []string             `json:"required"`
	Extra      bool                 `json:"additionalProperties"`
}
type ToolField struct {
	Minimum    int                  `json:"minimum,omitempty"`
	Maximum    int                  `json:"maximum,omitempty"`
	Type       string               `json:"type"`
	Items      *ToolField           `json:"items,omitempty"`
	Enum       []string             `json:"enum,omitempty"`
	MinItems   int                  `json:"minItems,omitempty"`
	MaxItems   int                  `json:"maxItems,omitempty"`
	Properties map[string]ToolField `json:"properties,omitempty"`
	Required   []string             `json:"required,omitempty"`
	Extra      *bool                `json:"additionalProperties,omitempty"`
}
