//go:build windows

package vault

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	goruntime "runtime"
	"syscall"
	"unicode/utf16"
	"unsafe"
)

const (
	foDelete          = 0x0003
	fofSilent         = 0x0004
	fofNoConfirmation = 0x0010
	fofAllowUndo      = 0x0040
	fofNoErrorUI      = 0x0400
)

// shFileOpStructW mirrors Win32 SHFILEOPSTRUCTW on 64-bit Windows.
type shFileOpStructW struct {
	hwnd                  uintptr
	wFunc                 uint32
	pFrom                 *uint16
	pTo                   *uint16
	fFlags                uint16
	fAnyOperationsAborted int32
	hNameMappings         uintptr
	lpszProgressTitle     *uint16
}

var (
	shell32DLL          = syscall.NewLazyDLL("shell32.dll")
	procSHFileOperation = shell32DLL.NewProc("SHFileOperationW")
)

// MoveToTrash sends a file to the Windows Recycle Bin via SHFileOperationW
// with FOF_ALLOWUNDO instead of permanently deleting it.
func MoveToTrash(path string) error {
	abs, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	info, err := os.Stat(abs)
	if err != nil {
		return err
	}
	if info.IsDir() {
		return errors.New("refusing to trash a directory as a note")
	}

	from := append(utf16.Encode([]rune(abs)), 0, 0)
	op := shFileOpStructW{
		wFunc:  foDelete,
		pFrom:  &from[0],
		fFlags: fofAllowUndo | fofNoConfirmation | fofSilent | fofNoErrorUI,
	}

	ret, _, _ := procSHFileOperation.Call(uintptr(unsafe.Pointer(&op)))
	goruntime.KeepAlive(from)
	goruntime.KeepAlive(&op)
	if ret != 0 {
		return fmt.Errorf("move to recycle bin failed (code 0x%x)", ret)
	}
	if op.fAnyOperationsAborted != 0 {
		return errors.New("move to recycle bin aborted")
	}
	return nil
}
