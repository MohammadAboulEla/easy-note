package settings

import "testing"

func TestUpdateSettingsPersistenceAndMetadataPreservation(t *testing.T) {
	dir := t.TempDir()
	store := NewStore(dir)
	store.Load()

	if !store.Update().AutoCheck {
		t.Fatal("expected AutoCheck to default to true")
	}

	store.SetUpdateMeta("2027-01-02T12:00:00Z", `"etag-abc"`)
	store.SetSkippedVersion("1.2.0")

	// Simulate a debounced UI SaveSettings call toggling AutoCheck to false with stale metadata.
	in := store.Get()
	in.Update.AutoCheck = false
	in.Update.ETag = ""
	in.Update.LastCheckedAt = ""
	in.Update.SkippedVersion = ""
	saved := store.Save(in)

	if saved.Update.AutoCheck {
		t.Fatal("expected AutoCheck=false to be persisted")
	}
	if saved.Update.ETag != `"etag-abc"` || saved.Update.LastCheckedAt != "2027-01-02T12:00:00Z" || saved.Update.SkippedVersion != "1.2.0" {
		t.Fatalf("expected backend update metadata to be preserved, got %+v", saved.Update)
	}

	// Reload from disk and verify round-trip.
	reloaded := NewStore(dir)
	reloaded.Load()
	got := reloaded.Update()
	if got.AutoCheck || got.ETag != `"etag-abc"` || got.LastCheckedAt != "2027-01-02T12:00:00Z" || got.SkippedVersion != "1.2.0" {
		t.Fatalf("unexpected reloaded UpdateSettings: %+v", got)
	}
}
