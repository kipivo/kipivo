package host

import (
	"context"
	"os"
	"path/filepath"
	"strings"

	acp "github.com/coder/acp-go-sdk"
)

// inside resolves one absolute path and requires the result to stay in the
// open project, after following every symlink on the way.
func (a *externalAgent) inside(raw string) (string, error) {
	if !filepath.IsAbs(raw) || len(raw) > 4096 || strings.ContainsAny(raw, "\x00\r\n") {
		return "", errAccess
	}
	root, err := filepath.EvalSymlinks(a.cwd)
	if err != nil {
		return "", errAccess
	}
	target, err := filepath.EvalSymlinks(raw)
	if err != nil {
		return "", errAccess
	}
	rel, err := filepath.Rel(root, target)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", errAccess
	}
	return target, nil
}

// target resolves a file that may not exist yet through its directory.
func (a *externalAgent) target(raw string) (string, error) {
	dir, base := filepath.Split(filepath.Clean(raw))
	if base == "" || base == "." || base == ".." {
		return "", errAccess
	}
	real, err := a.inside(strings.TrimSuffix(dir, string(filepath.Separator)))
	if err != nil {
		return "", err
	}
	return filepath.Join(real, base), nil
}

const maxRead = 256 << 10

func (a *externalAgent) ReadTextFile(ctx context.Context, r acp.ReadTextFileRequest) (acp.ReadTextFileResponse, error) {
	ctx, cancel, err := a.requestContext(ctx, r.SessionId)
	if err != nil {
		return acp.ReadTextFileResponse{}, err
	}
	defer cancel()
	text, err := a.readProjectText(r.Path)
	if err != nil {
		return acp.ReadTextFileResponse{}, err
	}
	text, err = acpTextRange(text, r.Line, r.Limit)
	if err != nil {
		return acp.ReadTextFileResponse{}, err
	}
	if ctx.Err() != nil {
		return acp.ReadTextFileResponse{}, errStopped
	}
	return acp.ReadTextFileResponse{Content: text}, nil
}

func (a *externalAgent) readProjectText(raw string) (string, error) {
	path, err := a.inside(raw)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxRead {
		return "", errInvalid
	}
	data, err := os.ReadFile(path)
	if err != nil || len(data) > maxRead {
		return "", errInvalid
	}
	return string(data), nil
}

func acpTextRange(text string, line, limit *int64) (string, error) {
	if line == nil && limit == nil {
		return text, nil
	}
	lines := strings.Split(text, "\n")
	if line != nil {
		if *line < 1 || *line > int64(len(lines))+1 {
			return "", errInvalid
		}
		lines = lines[*line-1:]
	}
	if limit != nil && *limit >= 0 && *limit < int64(len(lines)) {
		lines = lines[:*limit]
	}
	return strings.Join(lines, "\n"), nil
}

func (a *externalAgent) WriteTextFile(ctx context.Context, r acp.WriteTextFileRequest) (acp.WriteTextFileResponse, error) {
	ctx, cancel, err := a.requestContext(ctx, r.SessionId)
	if err != nil {
		return acp.WriteTextFileResponse{}, err
	}
	defer cancel()
	path, err := a.approveWrite(ctx, r)
	if err != nil {
		return acp.WriteTextFileResponse{}, err
	}
	return acp.WriteTextFileResponse{}, writeACPFile(ctx, path, r.Content)
}

func (a *externalAgent) approveWrite(ctx context.Context, r acp.WriteTextFileRequest) (string, error) {
	if len(r.Content) > maxRead || strings.ContainsRune(r.Content, 0) {
		return "", errInvalid
	}
	path, err := a.target(r.Path)
	if err != nil {
		return "", err
	}
	return path, a.confirmAction(ctx, "acp-write", path)
}

func writeACPFile(ctx context.Context, path, content string) error {
	mode, err := acpFileMode(path)
	if err != nil {
		return err
	}
	temp, err := os.CreateTemp(filepath.Dir(path), ".acp-*")
	if err != nil {
		return errStore
	}
	defer os.Remove(temp.Name())
	if err := writeAndCloseACPFile(temp, content, mode); err != nil {
		return err
	}
	if ctx.Err() != nil {
		return errStopped
	}
	if os.Rename(temp.Name(), path) != nil {
		return errStore
	}
	return nil
}

func acpFileMode(path string) (os.FileMode, error) {
	info, err := os.Stat(path)
	if err != nil {
		return 0644, nil
	}
	if !info.Mode().IsRegular() {
		return 0, errInvalid
	}
	return info.Mode().Perm(), nil
}

func writeAndCloseACPFile(temp *os.File, content string, mode os.FileMode) error {
	_, err := temp.WriteString(content)
	if err == nil {
		err = temp.Chmod(mode)
	}
	if closeErr := temp.Close(); err != nil || closeErr != nil {
		return errStore
	}
	return nil
}
