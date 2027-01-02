//go:build !windows

package updater

import "errors"

// CleanupOldFiles is a no-op on non-Windows platforms.
func CleanupOldFiles(string) {}

// ReadAndClearUpdateError returns empty on non-Windows platforms.
func ReadAndClearUpdateError(string) string { return "" }

// CheckApplyFlag is a no-op on non-Windows platforms.
func CheckApplyFlag([]string) (bool, int) { return false, 0 }

// LaunchHelper is unsupported on non-Windows platforms.
func LaunchHelper(string, []string) error {
	return errors.New("in-app binary replacement is only supported on Windows")
}
