package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"kipivo.local/kipivo/internal/extensions"
)

func pluginCommand(ctx context.Context, args []string, in io.Reader, out, stderr io.Writer) int {
	if !(len(args) == 2 && args[0] == "inspect" || len(args) == 3 && args[0] == "test") {
		fmt.Fprintln(stderr, "Usage: kipivo plugin inspect FILE or kipivo plugin test FILE TOOL < args.json")
		return 2
	}
	path := args[1]
	ext := strings.ToLower(filepath.Ext(path))
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > extensions.MaxPluginBytes || (ext != ".ts" && ext != ".js") {
		fmt.Fprintln(stderr, "Expected a .ts or .js file up to 128 KiB.")
		return 2
	}
	file, err := os.Open(path)
	if err != nil {
		return 1
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, extensions.MaxPluginBytes+1))
	if err != nil {
		return 1
	}
	encoder := json.NewEncoder(out)
	if args[0] == "inspect" {
		plugin, err := extensions.InspectPlugin(ctx, "preview", string(data))
		if err != nil {
			fmt.Fprintln(stderr, "Cannot inspect plugin. Check the source, imports and tool definitions.")
			return 1
		}
		if encoder.Encode(plugin.Tools) != nil {
			return 1
		}
		return 0
	}
	raw, err := io.ReadAll(io.LimitReader(in, extensions.MaxPluginArguments+1))
	if err != nil || len(raw) > extensions.MaxPluginArguments || !json.Valid(raw) {
		fmt.Fprintln(stderr, "Pipe a JSON object up to 32 KiB on stdin.")
		return 2
	}
	result, err := extensions.PreviewPlugin(ctx, string(data), args[2], raw)
	if err != nil {
		fmt.Fprintln(stderr, "Plugin test failed. Check the tool name, arguments and implementation.")
		return 1
	}
	if encoder.Encode(map[string]string{"text": result.Content}) != nil {
		return 1
	}
	return 0
}
