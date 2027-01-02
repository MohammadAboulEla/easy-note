//go:build windows

package updater

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"memo/internal/settings"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func jsonResponse(status int, body any, headers map[string]string) *http.Response {
	var buf bytes.Buffer
	if body != nil {
		_ = json.NewEncoder(&buf).Encode(body)
	}
	h := make(http.Header)
	for k, v := range headers {
		h.Set(k, v)
	}
	return &http.Response{
		StatusCode: status,
		Header:     h,
		Body:       io.NopCloser(&buf),
	}
}

func bytesResponse(status int, raw []byte) *http.Response {
	return &http.Response{
		StatusCode:    status,
		ContentLength: int64(len(raw)),
		Header:        make(http.Header),
		Body:          io.NopCloser(bytes.NewReader(raw)),
	}
}

func TestSemverParseAndCompare(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"1.1.0", "1.2.0", -1},
		{"v1.2.0", "1.2.0", 0},
		{"1.2.0-beta", "1.2.0", -1},
		{"1.2.1", "1.2.0", 1},
		{"v1.2", "1.2.0", 0},
		{"1.10.0", "1.2.0", 1},
	}
	for _, tc := range cases {
		va, err := ParseVersion(tc.a)
		if err != nil {
			t.Fatalf("ParseVersion(%q): %v", tc.a, err)
		}
		vb, err := ParseVersion(tc.b)
		if err != nil {
			t.Fatalf("ParseVersion(%q): %v", tc.b, err)
		}
		if got := va.Compare(vb); got != tc.want {
			t.Errorf("Compare(%q, %q) = %d, want %d", tc.a, tc.b, got, tc.want)
		}
	}

	if got := ExtractAssetVersion("EasyNote-v1.2.0-win64.zip"); got != "1.2.0" {
		t.Fatalf("ExtractAssetVersion standard = %q, want 1.2.0", got)
	}
	if got := ExtractAssetVersion("EasyNoteV1.0.0.zip"); got != "1.0.0" {
		t.Fatalf("ExtractAssetVersion legacy = %q, want 1.0.0", got)
	}
	if got := ExtractAssetVersion("other-archive.zip"); got != "" {
		t.Fatalf("ExtractAssetVersion unrelated = %q, want empty", got)
	}
}

func makeTestZip(t *testing.T, files map[string]string) ([]byte, string) {
	t.Helper()
	p := filepath.Join(t.TempDir(), "test.zip")
	f, err := os.Create(p)
	if err != nil {
		t.Fatalf("create zip: %v", err)
	}
	zw := zip.NewWriter(f)
	for name, body := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatalf("zip create %s: %v", name, err)
		}
		if _, err := w.Write([]byte(body)); err != nil {
			t.Fatalf("zip write %s: %v", name, err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("zip close: %v", err)
	}
	if err := f.Close(); err != nil {
		t.Fatalf("file close: %v", err)
	}
	raw, err := os.ReadFile(p)
	if err != nil {
		t.Fatalf("read zip: %v", err)
	}
	sum := sha256.Sum256(raw)
	return raw, hex.EncodeToString(sum[:])
}

func TestManagerCheckStableOnlyAndETag(t *testing.T) {
	oldAPI := DefaultReleasesAPIURL
	defer func() { DefaultReleasesAPIURL = oldAPI }()
	DefaultReleasesAPIURL = "https://api.github.com/repos/MohammadAboulEla/easy-note/releases?per_page=15"

	rt := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("If-None-Match") == `"etag-1"` {
			return bytesResponse(http.StatusNotModified, nil), nil
		}
		releases := []ghRelease{
			{
				TagName: "v9.0.0",
				Draft:   true,
				Assets:  []ghAsset{{Name: "EasyNote-v9.0.0-win64.zip", BrowserDownloadURL: "https://github.com/MohammadAboulEla/easy-note/releases/download/v9.0.0/EasyNote-v9.0.0-win64.zip"}},
			},
			{
				TagName:    "v2.0.0-beta",
				Prerelease: true,
				Assets:     []ghAsset{{Name: "EasyNote-v2.0.0-beta-win64.zip", Digest: "sha256:" + strings.Repeat("a", 64), BrowserDownloadURL: "https://github.com/MohammadAboulEla/easy-note/releases/download/v2.0.0-beta/EasyNote-v2.0.0-beta-win64.zip"}},
			},
			{
				TagName:     "v1.2.0",
				Name:        "EasyNote v1.2.0",
				Body:        "- In-app auto updater",
				PublishedAt: "2027-01-02T12:00:00Z",
				Assets: []ghAsset{{
					Name:               "EasyNote-v1.2.0-win64.zip",
					Size:               2048,
					Digest:             "sha256:" + strings.Repeat("a", 64),
					BrowserDownloadURL: "https://github.com/MohammadAboulEla/easy-note/releases/download/v1.2.0/EasyNote-v1.2.0-win64.zip",
				}},
			},
		}
		return jsonResponse(http.StatusOK, releases, map[string]string{"ETag": `"etag-1"`}), nil
	})

	cfg := settings.UpdateSettings{AutoCheck: true}
	mgr := New("1.1.0", t.TempDir(), nil, func() settings.UpdateSettings { return cfg }, func(last, etag string) {
		cfg.LastCheckedAt = last
		cfg.ETag = etag
	})
	mgr.httpClient.Transport = rt

	st, err := mgr.Check(context.Background(), false)
	if err != nil {
		t.Fatalf("Check: %v", err)
	}
	if st.State != StateAvailable || st.LatestVersion != "1.2.0" {
		t.Fatalf("got state=%s latest=%s, want available/1.2.0", st.State, st.LatestVersion)
	}
	if cfg.ETag != `"etag-1"` {
		t.Fatalf("saved ETag = %q, want %q", cfg.ETag, `"etag-1"`)
	}

	// Second silent check hits 304 Not Modified and preserves available state.
	st2, err := mgr.Check(context.Background(), false)
	if err != nil {
		t.Fatalf("Check 304: %v", err)
	}
	if st2.State != StateAvailable || st2.LatestVersion != "1.2.0" {
		t.Fatalf("after 304 got state=%s latest=%s, want available/1.2.0", st2.State, st2.LatestVersion)
	}

	// A fresh Manager created after restart with a persisted ETag must NOT send
	// If-None-Match on its first check, so an available update is still surfaced.
	restarted := New("1.1.0", t.TempDir(), nil, func() settings.UpdateSettings { return cfg }, nil)
	restarted.httpClient.Transport = rt
	stRestart, err := restarted.Check(context.Background(), false)
	if err != nil {
		t.Fatalf("Check after restart: %v", err)
	}
	if stRestart.State != StateAvailable || stRestart.LatestVersion != "1.2.0" {
		t.Fatalf("after restart with persisted ETag got state=%s latest=%s, want available/1.2.0", stRestart.State, stRestart.LatestVersion)
	}

	// Skipping the version suppresses silent checks, while manual checks still surface it.
	cfg.SkippedVersion = "1.2.0"
	cfg.ETag = ""
	stSilent, err := mgr.Check(context.Background(), false)
	if err != nil {
		t.Fatalf("Check skipped silent: %v", err)
	}
	if stSilent.State != StateUpToDate {
		t.Fatalf("skipped silent state = %s, want up_to_date", stSilent.State)
	}
	stManual, err := mgr.Check(context.Background(), true)
	if err != nil {
		t.Fatalf("Check skipped manual: %v", err)
	}
	if stManual.State != StateAvailable {
		t.Fatalf("skipped manual state = %s, want available", stManual.State)
	}
}

func TestManagerDownloadVerifyAndZipSlip(t *testing.T) {
	oldAPI := DefaultReleasesAPIURL
	defer func() { DefaultReleasesAPIURL = oldAPI }()
	DefaultReleasesAPIURL = "https://api.github.com/repos/MohammadAboulEla/easy-note/releases?per_page=15"

	validZip, validSHA := makeTestZip(t, map[string]string{
		"EasyNote.exe":  "new-exe",
		"settings.json": "should-be-ignored",
		"notes/my.md":   "should-be-ignored",
	})
	badZip, badZipSHA := makeTestZip(t, map[string]string{
		"../../evil.txt": "pwn",
		"EasyNote.exe":   "exe",
	})

	serveZip := validZip
	serveSHA := validSHA
	rt := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		switch r.URL.Path {
		case "/repos/MohammadAboulEla/easy-note/releases":
			return jsonResponse(http.StatusOK, []ghRelease{{
				TagName: "v1.2.0",
				Assets: []ghAsset{{
					Name:               "EasyNote-v1.2.0-win64.zip",
					Size:               int64(len(serveZip)),
					Digest:             "sha256:" + serveSHA,
					BrowserDownloadURL: "https://github.com/MohammadAboulEla/easy-note/releases/download/v1.2.0/EasyNote-v1.2.0-win64.zip",
				}},
			}}, nil), nil
		case "/MohammadAboulEla/easy-note/releases/download/v1.2.0/EasyNote-v1.2.0-win64.zip":
			return bytesResponse(http.StatusOK, serveZip), nil
		default:
			return bytesResponse(http.StatusNotFound, nil), nil
		}
	})

	installDir := t.TempDir()
	mgr := New("1.1.0", installDir, nil, nil, nil)
	mgr.httpClient.Transport = rt
	if _, err := mgr.Check(context.Background(), true); err != nil {
		t.Fatalf("Check: %v", err)
	}
	if err := mgr.Download(context.Background()); err != nil {
		t.Fatalf("Download valid: %v", err)
	}
	if mgr.Status().State != StateReady {
		t.Fatalf("state = %s, want ready", mgr.Status().State)
	}
	if _, err := os.Stat(filepath.Join(installDir, stageDirName, "settings.json")); !os.IsNotExist(err) {
		t.Fatal("settings.json must never be staged from update archive")
	}
	if _, err := os.Stat(filepath.Join(installDir, stageDirName, "notes", "my.md")); !os.IsNotExist(err) {
		t.Fatal("markdown notes must never be staged from update archive")
	}

	// Mismatched SHA-256 must fail.
	serveSHA = strings.Repeat("b", 64)
	mgrBadHash := New("1.1.0", t.TempDir(), nil, nil, nil)
	mgrBadHash.httpClient.Transport = rt
	if _, err := mgrBadHash.Check(context.Background(), true); err != nil {
		t.Fatalf("Check badHash: %v", err)
	}
	if err := mgrBadHash.Download(context.Background()); err == nil || !strings.Contains(err.Error(), "SHA-256 mismatch") {
		t.Fatalf("expected SHA-256 mismatch error, got: %v", err)
	}

	// Zip-Slip path must be rejected.
	serveZip = badZip
	serveSHA = badZipSHA
	mgrSlip := New("1.1.0", t.TempDir(), nil, nil, nil)
	mgrSlip.httpClient.Transport = rt
	if _, err := mgrSlip.Check(context.Background(), true); err != nil {
		t.Fatalf("Check zipSlip: %v", err)
	}
	if err := mgrSlip.Download(context.Background()); err == nil || !strings.Contains(err.Error(), "unsafe path") {
		t.Fatalf("expected unsafe path error, got: %v", err)
	}
}

func TestManagerDownloadChecksumFailClosedAndFallback(t *testing.T) {
	oldAPI := DefaultReleasesAPIURL
	defer func() { DefaultReleasesAPIURL = oldAPI }()
	DefaultReleasesAPIURL = "https://api.github.com/repos/MohammadAboulEla/easy-note/releases?per_page=15"

	validZip, validSHA := makeTestZip(t, map[string]string{
		"EasyNote.exe": "new-exe",
	})

	// 1. Release with no Digest and no SHA256SUMS.txt is rejected fail-closed.
	rtNoSum := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		return jsonResponse(http.StatusOK, []ghRelease{{
			TagName: "v1.2.0",
			Assets: []ghAsset{{
				Name:               "EasyNote-v1.2.0-win64.zip",
				Size:               int64(len(validZip)),
				BrowserDownloadURL: "https://github.com/MohammadAboulEla/easy-note/releases/download/v1.2.0/EasyNote-v1.2.0-win64.zip",
			}},
		}}, nil), nil
	})
	mgrNoSum := New("1.1.0", t.TempDir(), nil, nil, nil)
	mgrNoSum.httpClient.Transport = rtNoSum
	if st, err := mgrNoSum.Check(context.Background(), true); err == nil || st.State != StateError {
		t.Fatalf("expected Check error when no checksum exists, got state=%s err=%v", st.State, err)
	}

	// 2. Release with valid SHA256SUMS.txt fallback succeeds.
	rtFallback := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		switch r.URL.Path {
		case "/repos/MohammadAboulEla/easy-note/releases":
			return jsonResponse(http.StatusOK, []ghRelease{{
				TagName: "v1.2.0",
				Assets: []ghAsset{
					{
						Name:               "EasyNote-v1.2.0-win64.zip",
						Size:               int64(len(validZip)),
						BrowserDownloadURL: "https://github.com/MohammadAboulEla/easy-note/releases/download/v1.2.0/EasyNote-v1.2.0-win64.zip",
					},
					{
						Name:               "SHA256SUMS.txt",
						BrowserDownloadURL: "https://github.com/MohammadAboulEla/easy-note/releases/download/v1.2.0/SHA256SUMS.txt",
					},
				},
			}}, nil), nil
		case "/MohammadAboulEla/easy-note/releases/download/v1.2.0/EasyNote-v1.2.0-win64.zip":
			return bytesResponse(http.StatusOK, validZip), nil
		case "/MohammadAboulEla/easy-note/releases/download/v1.2.0/SHA256SUMS.txt":
			return bytesResponse(http.StatusOK, []byte(validSHA+"  EasyNote-v1.2.0-win64.zip\n")), nil
		default:
			return bytesResponse(http.StatusNotFound, nil), nil
		}
	})
	mgrValid := New("1.1.0", t.TempDir(), nil, nil, nil)
	mgrValid.httpClient.Transport = rtFallback
	if _, err := mgrValid.Check(context.Background(), true); err != nil {
		t.Fatalf("Check fallback: %v", err)
	}
	if err := mgrValid.Download(context.Background()); err != nil {
		t.Fatalf("Download fallback: %v", err)
	}
	if mgrValid.Status().State != StateReady {
		t.Fatalf("state = %s, want ready", mgrValid.Status().State)
	}
}

func TestApplyUpdateSwapCleanupAndRollback(t *testing.T) {
	targetDir := t.TempDir()
	stageDir := filepath.Join(targetDir, stageDirName)
	if err := os.MkdirAll(stageDir, 0o755); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(targetDir, "EasyNote.exe"), []byte("old-exe"), 0o644)
	_ = os.WriteFile(filepath.Join(stageDir, "EasyNote.exe"), []byte("new-exe"), 0o644)

	if err := ApplyUpdate(0, targetDir, stageDir, "1.1.0", false); err != nil {
		t.Fatalf("ApplyUpdate: %v", err)
	}
	gotExe, _ := os.ReadFile(filepath.Join(targetDir, "EasyNote.exe"))
	if string(gotExe) != "new-exe" {
		t.Fatalf("got exe=%q, want new-exe", gotExe)
	}

	CleanupOldFiles(targetDir)
	if _, err := os.Stat(filepath.Join(targetDir, "EasyNote.exe.old")); !os.IsNotExist(err) {
		t.Fatal("expected EasyNote.exe.old to be removed by CleanupOldFiles")
	}

	// Rollback test: block backup path with a non-empty directory.
	rbTarget := t.TempDir()
	rbStage := filepath.Join(rbTarget, stageDirName)
	_ = os.MkdirAll(rbStage, 0o755)
	_ = os.WriteFile(filepath.Join(rbTarget, "EasyNote.exe"), []byte("orig-exe"), 0o644)
	_ = os.MkdirAll(filepath.Join(rbTarget, "EasyNote.exe.old"), 0o755)
	_ = os.WriteFile(filepath.Join(rbTarget, "EasyNote.exe.old", "blocker"), []byte("x"), 0o644)
	_ = os.WriteFile(filepath.Join(rbStage, "EasyNote.exe"), []byte("new-exe"), 0o644)

	if err := ApplyUpdate(0, rbTarget, rbStage, "1.1.0", false); err == nil {
		t.Fatal("expected ApplyUpdate failure when backup path is blocked")
	}
	if msg := ReadAndClearUpdateError(rbTarget); msg == "" {
		t.Fatal("expected rollback error message to be written")
	}

	// FailApply reverts StateApplying back to StateReady with error message.
	mgr := New("1.1.0", rbTarget, nil, nil, nil)
	mgr.mu.Lock()
	mgr.status.State = StateApplying
	mgr.status.StagedDir = rbStage
	mgr.mu.Unlock()
	mgr.FailApply(os.ErrPermission)
	if st := mgr.Status(); st.State != StateReady || st.Error == "" {
		t.Fatalf("FailApply got state=%s err=%q, want ready with error", st.State, st.Error)
	}
}
