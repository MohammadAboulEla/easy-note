//go:build !windows

package vault

import (
	"errors"
	"os"
)

// MoveToTrash removes a file on non-Windows platforms.
func MoveToTrash(path string) error {
	info, err := os.Stat(path)
	if err != nil {
		return err
	}
	if info.IsDir() {
		return errors.New("refusing to trash a directory as a note")
	}
	return os.Remove(path)
}
