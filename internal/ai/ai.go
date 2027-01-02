package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"memo/internal/settings"
)

// TweakRequest is a request to rewrite a selected piece of text. Either Action
// (a preset) or Prompt (a custom instruction) drives the rewrite.
type TweakRequest struct {
	ID     string `json:"id"`
	Action string `json:"action"`
	Prompt string `json:"prompt"`
	Text   string `json:"text"`

	SystemPrompt     string  `json:"systemPrompt"`
	Tone             string  `json:"tone"`
	Language         string  `json:"language"`
	Verbosity        string  `json:"verbosity"`
	Temperature      float64 `json:"temperature"`
	PreserveMarkdown bool    `json:"preserveMarkdown"`
}

// Client handles OpenAI-compatible text tweaks and cancellation.
type Client struct {
	mu       sync.Mutex
	dataDir  string
	inflight map[string]context.CancelFunc
}

// NewClient constructs an AI Client whose .env fallback inspects dataDir.
func NewClient(dataDir string) *Client {
	return &Client{
		dataDir:  dataDir,
		inflight: make(map[string]context.CancelFunc),
	}
}

// SetDataDir updates the app data dir searched for .env keys.
func (c *Client) SetDataDir(dir string) {
	c.mu.Lock()
	c.dataDir = dir
	c.mu.Unlock()
}

type chatMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type chatRequest struct {
	Model       string        `json:"model"`
	Messages    []chatMessage `json:"messages"`
	Temperature float64       `json:"temperature"`
	Stream      bool          `json:"stream"`
}

type chatResponse struct {
	Choices []struct {
		Message chatMessage `json:"message"`
	} `json:"choices"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error"`
}

func actionInstruction(action, prompt string) string {
	switch action {
	case "improve":
		return "Improve the writing for clarity, flow, and concision while preserving the original meaning and tone."
	case "shorten":
		return "Make the text more concise without losing essential meaning."
	case "grammar":
		return "Fix only grammar, spelling, and punctuation. Do not change wording or style otherwise."
	case "formal":
		return "Rewrite the text in a more formal, professional tone."
	case "summarize":
		return "Summarize the text concisely."
	default:
		if strings.TrimSpace(prompt) != "" {
			return prompt
		}
		return "Improve the writing while preserving meaning."
	}
}

func trimURL(u string) string { return strings.TrimRight(strings.TrimSpace(u), "/") }

func envFromDotEnv(path, name string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		line = strings.TrimPrefix(line, "export ")
		k, v, ok := strings.Cut(line, "=")
		if !ok || strings.TrimSpace(k) != name {
			continue
		}
		v = strings.TrimSpace(v)
		v = strings.Trim(v, `"'`)
		return v
	}
	return ""
}

func isLocalBaseURL(raw string) bool {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return false
	}
	h := strings.ToLower(u.Hostname())
	return h == "localhost" || h == "127.0.0.1" || h == "::1"
}

func (c *Client) resolveAPIKey(cfg settings.ApiConfig) (string, error) {
	if !cfg.UseEnvKey {
		if strings.TrimSpace(cfg.APIKey) == "" {
			if isLocalBaseURL(cfg.BaseURL) {
				return "", nil
			}
			return "", errors.New("no API key configured — add one in Settings → API")
		}
		return cfg.APIKey, nil
	}
	name := strings.TrimSpace(cfg.EnvVar)
	if name == "" {
		name = "OPENAI_API_KEY"
	}
	if v := strings.TrimSpace(os.Getenv(name)); v != "" {
		return v, nil
	}
	c.mu.Lock()
	dataDir := c.dataDir
	c.mu.Unlock()
	if dataDir != "" {
		if v := envFromDotEnv(filepath.Join(dataDir, ".env"), name); v != "" {
			return v, nil
		}
	}
	if cwd, err := os.Getwd(); err == nil {
		if v := envFromDotEnv(filepath.Join(cwd, ".env"), name); v != "" {
			return v, nil
		}
	}
	if isLocalBaseURL(cfg.BaseURL) {
		return "", nil
	}
	return "", fmt.Errorf("no key found in environment variable %s or a .env file (app data folder or working directory)", name)
}

func postChat(ctx context.Context, cfg settings.ApiConfig, messages []chatMessage, temperature float64) (string, error) {
	if trimURL(cfg.BaseURL) == "" {
		return "", errors.New("no base URL configured — set one in Settings → API")
	}
	if strings.TrimSpace(cfg.APIKey) == "" && !isLocalBaseURL(cfg.BaseURL) {
		return "", errors.New("no API key configured — add one in Settings → API")
	}

	payload := chatRequest{
		Model:       cfg.Model,
		Messages:    messages,
		Temperature: temperature,
		Stream:      false,
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}

	endpoint := trimURL(cfg.BaseURL) + "/chat/completions"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	if strings.TrimSpace(cfg.APIKey) != "" {
		req.Header.Set("Authorization", "Bearer "+cfg.APIKey)
	}

	resp, err := (&http.Client{Timeout: 60 * time.Second}).Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))

	var parsed chatResponse
	_ = json.Unmarshal(raw, &parsed)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		if parsed.Error != nil && parsed.Error.Message != "" {
			return "", fmt.Errorf("%s (HTTP %d)", parsed.Error.Message, resp.StatusCode)
		}
		return "", fmt.Errorf("request failed (HTTP %d)", resp.StatusCode)
	}
	if len(parsed.Choices) == 0 {
		return "", errors.New("the model returned no choices")
	}
	return strings.TrimSpace(parsed.Choices[0].Message.Content), nil
}

const defaultSystemPrompt = "You are a precise writing assistant embedded in a notes app. " +
	"Rewrite the user's text per the instruction."

func composeSystem(req TweakRequest) string {
	base := strings.TrimSpace(req.SystemPrompt)
	if base == "" {
		base = defaultSystemPrompt
	}
	var b strings.Builder
	b.WriteString(base)
	if t := strings.TrimSpace(req.Tone); t != "" && t != "neutral" {
		b.WriteString(" Use a " + t + " tone.")
	}
	if l := strings.TrimSpace(req.Language); l != "" {
		b.WriteString(" Write the result in " + l + ".")
	}
	switch req.Verbosity {
	case "concise":
		b.WriteString(" Be concise.")
	case "detailed":
		b.WriteString(" Be thorough and detailed.")
	}
	if req.PreserveMarkdown {
		b.WriteString(" Preserve the markdown structure of the text.")
	}
	b.WriteString(" Return ONLY the rewritten text — no preamble, no quotes, no explanations, no markdown code fences.")
	return b.String()
}

// TweakText rewrites the selected text using cfg and registers a cancelable
// context under reqIn.ID.
func (c *Client) TweakText(parent context.Context, cfg settings.ApiConfig, reqIn TweakRequest) (string, error) {
	if strings.TrimSpace(reqIn.Text) == "" {
		return "", errors.New("no text selected")
	}
	key, err := c.resolveAPIKey(cfg)
	if err != nil {
		return "", err
	}
	cfg.APIKey = key

	temp := reqIn.Temperature
	if temp <= 0 || temp > 1 {
		temp = 0.4
	}

	system := composeSystem(reqIn)
	user := actionInstruction(reqIn.Action, reqIn.Prompt) + "\n\nText:\n" + reqIn.Text

	if parent == nil {
		parent = context.Background()
	}
	ctx, cancel := context.WithTimeout(parent, 120*time.Second)
	defer cancel()

	if reqIn.ID != "" {
		c.mu.Lock()
		c.inflight[reqIn.ID] = cancel
		c.mu.Unlock()
		defer func() {
			c.mu.Lock()
			delete(c.inflight, reqIn.ID)
			c.mu.Unlock()
		}()
	}

	return postChat(ctx, cfg, []chatMessage{
		{Role: "system", Content: system},
		{Role: "user", Content: user},
	}, temp)
}

// CancelTweak aborts an in-flight TweakText identified by id.
func (c *Client) CancelTweak(id string) {
	c.mu.Lock()
	cancel := c.inflight[id]
	c.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// TestConnection validates cfg with a minimal completion request.
func (c *Client) TestConnection(parent context.Context, cfg settings.ApiConfig) (string, error) {
	key, err := c.resolveAPIKey(cfg)
	if err != nil {
		return "", err
	}
	cfg.APIKey = key

	if parent == nil {
		parent = context.Background()
	}
	ctx, cancel := context.WithTimeout(parent, 30*time.Second)
	defer cancel()

	_, err = postChat(ctx, cfg, []chatMessage{
		{Role: "user", Content: "Reply with the single word: ok"},
	}, 0.4)
	if err != nil {
		return "", err
	}
	return "Connection successful.", nil
}
