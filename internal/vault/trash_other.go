//go:build !windows

package vault

import "os"

// MoveToTrash removes a file on non-Windows platforms.
func MoveToTrash(path string) error {
	return os.Remove(path)
}
