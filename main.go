package main

import (
	"embed"
	"os"
	"strings"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"

	"memo/internal/updater"
)

//go:embed all:frontend/dist
var assets embed.FS

func main() {
	if handled, code := updater.CheckApplyFlag(os.Args[1:]); handled {
		os.Exit(code)
	}

	// Create an instance of the app structure
	app := NewApp()
	for _, arg := range os.Args[1:] {
		if strings.HasPrefix(arg, "--updated-from=") {
			app.updatedFrom = strings.TrimPrefix(arg, "--updated-from=")
		}
	}

	// Create application with options
	err := wails.Run(&options.App{
		Title:     "EasyNote",
		Width:     1100,
		Height:    760,
		MinWidth:  720,
		MinHeight: 480,
		// Frameless: the custom (LTR-locked) title bar inside the app fully
		// replaces the OS window chrome. Drag via `--wails-draggable:drag`.
		Frameless: true,
		AssetServer: &assetserver.Options{
			Assets: assets,
		},
		// Matches the dark theme --paper token (#16171a) so there is no flash
		// of a mismatched background before the frontend paints.
		BackgroundColour: &options.RGBA{R: 0x16, G: 0x17, B: 0x1a, A: 1},
		OnStartup:        app.startup,
		OnBeforeClose:    app.beforeClose,
		OnShutdown:       app.shutdown,
		SingleInstanceLock: &options.SingleInstanceLock{
			UniqueId:               "com.makadi.easynote",
			OnSecondInstanceLaunch: app.onSecondInstanceLaunch,
		},
		Bind: []interface{}{
			app,
		},
	})

	if err != nil {
		println("Error:", err.Error())
	}
}
