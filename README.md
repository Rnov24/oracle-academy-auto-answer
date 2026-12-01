# Oracle Academy Auto Answer

A Manifest V3 browser extension for Chrome, Edge, and Chromium browsers that assists with **Oracle Academy** assessments (Oracle APEX Page 190) using any **OpenAI-compatible Chat Completions API** (`/chat/completions`).

## Features

- **Single & Multi-Select Support**: Automatically detects single-choice and multi-choice questions (`P190_ONLY_ONE_CHOICE` and `data-response-type="2"`), clicking or toggling choices cleanly.
- **OpenAI-Compatible Provider Presets**: Built-in presets for **OpenAI**, **Anthropic (Claude)**, **Google Gemini**, **OpenRouter**, **DeepSeek**, **Ollama (Local)**, and **Custom** endpoints.
- **Manual & Auto-Run Modes**:
  - **Manual (`Answer`)**: Solve the current question on demand, optionally auto-submitting after a configurable delay.
  - **Auto-Run (`Auto: ON`)**: Watches question changes via a 120 ms debounced `MutationObserver` to answer and advance through questions automatically.
- **Resilient Networking & Caching**:
  - Configurable request timeout (`AbortController`, default `20000` ms).
  - Bounded exponential backoff retries (with `Retry-After` support) on transient `429`, `502`, `503`, and `504` responses.
  - In-memory session LRU response cache (up to 200 entries keyed by question + model), clearable from the popup via **Clear Cache**.
- **Privacy-First Local Storage**: API keys and configuration are stored locally in `chrome.storage.local` and are only sent to your configured AI endpoint.
- **Assessment Safety Guards**: Never clicks **Complete Assessment** (`#B102388866620266126`), pauses automatically when the final confirmation dialog (`#assess_title_popup`) is visible, and turns off Auto-Run on errors.

---

## Installation (Chrome / Edge / Chromium)

1. **Get the extension files**:
   - Clone this repository:
     ```bash
     git clone https://github.com/Rnov24/oracle-academy-auto-answer.git
     cd oracle-academy-auto-answer
     ```
   - Or download and extract the release `.zip` archive to a permanent folder on your computer.
2. **Open the Extensions page**:
   - **Chrome / Chromium**: navigate to `chrome://extensions`
   - **Microsoft Edge**: navigate to `edge://extensions`
3. **Enable Developer mode**:
   - Toggle **Developer mode** on (top-right in Chrome, left sidebar or top-right in Edge).
4. **Load the extension**:
   - Click **Load unpacked** and select the cloned/extracted folder (the directory containing `manifest.json`).
5. **Updating the extension**:
   - After pulling new changes or editing files, return to `chrome://extensions` (`edge://extensions`) and click the **Reload** icon on the **Oracle Academy Auto Answer** card.

---

## Provider Setup

Click the extension icon in your browser toolbar to open the settings popup. Choose a **Provider Preset** under **Provider & Model** to auto-fill the **API Base URL** and a suggested **Model**, then enter your **API Key** (if required) and click **Save Settings**.

| Provider | Preset Option | API Base URL | Example Models | Get API Key / Docs |
| :--- | :--- | :--- | :--- | :--- |
| **OpenAI** | `OpenAI` | `https://api.openai.com/v1` | `gpt-4o-mini`, `gpt-4o` | [API Keys](https://platform.openai.com/api-keys) · [Models](https://platform.openai.com/docs/models) |
| **Anthropic (Claude)** | `Anthropic (Claude)` | `https://api.anthropic.com/v1` | `claude-sonnet-4-20250514`, `claude-3-5-haiku-latest` | [API Keys](https://console.anthropic.com/settings/keys) · [OpenAI SDK Docs](https://docs.anthropic.com/en/api/openai-sdk) |
| **Google Gemini** | `Google Gemini` | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-2.5-flash`, `gemini-2.5-pro` | [API Keys](https://aistudio.google.com/apikey) · [OpenAI Compatibility Docs](https://ai.google.dev/gemini-api/docs/openai) |
| **OpenRouter** | `OpenRouter` | `https://openrouter.ai/api/v1` | `openai/gpt-4o-mini`, `anthropic/claude-sonnet-4` | [API Keys](https://openrouter.ai/keys) · [Models](https://openrouter.ai/models) |
| **DeepSeek** | `DeepSeek` | `https://api.deepseek.com/v1` | `deepseek-chat`, `deepseek-reasoner` | [API Keys](https://platform.deepseek.com/api_keys) · [API Docs](https://api-docs.deepseek.com/) |
| **Ollama (Local)** | `Ollama (Local)` | `http://localhost:11434/v1` | `llama3.2`, `qwen2.5` | Local runtime (API key optional) |
| **LM Studio (Local)** | `Custom (OpenAI-compatible)` | `http://localhost:1234/v1` | Your loaded local model ID | Local runtime (API key optional) |
| **Groq** | `Custom (OpenAI-compatible)` | `https://api.groq.com/openai/v1` | `llama-3.3-70b-versatile` | OpenAI-compatible cloud endpoint |

### Provider Notes

- **Endpoint normalization**: The extension appends `/chat/completions` to your **API Base URL** automatically (unless your URL already ends with `/chat/completions`).
- **Anthropic (Claude)**: Uses Anthropic's [OpenAI-compatible endpoint](https://docs.anthropic.com/en/api/openai-sdk) (`https://api.anthropic.com/v1`).
- **Google Gemini**: Uses Gemini's [OpenAI compatibility endpoint](https://ai.google.dev/gemini-api/docs/openai) (`https://generativelanguage.googleapis.com/v1beta/openai`).
- **Local models (Ollama / LM Studio)**: Ensure your local server is running and accessible on `localhost`. An API key is optional for local endpoints.

---

## Configuration Options (Popup UI)

### Provider & Model
- **Provider Preset**: Populates **API Base URL** and a suggested **Model**; editing the Base URL to a non-preset URL automatically switches the selector to `Custom (OpenAI-compatible)`.
- **API Base URL**: Valid `http://` or `https://` base URL (default: `https://api.openai.com/v1`).
- **API Key**: Masked by default with a **Show / Hide** toggle. Stored locally in Chrome extension storage.
- **Model**: Model identifier expected by your chosen provider (default: `gpt-4o-mini`).

### Timing & Automation
- **Request Timeout (ms)**: Allowed API request duration before aborting (`1000`–`300000` ms, default: `20000`).
- **Submit Delay (ms)**: Delay after selecting answers before clicking **Submit** (`0`–`60000` ms, default: `800`).
- **Auto-submit after manual Answer click**: When checked, clicking **Answer** on the page also submits the question after **Submit Delay (ms)**.
- **Auto-run across questions**: When checked, automatically solves each new question and submits after **Submit Delay (ms)**.

### Actions
- **Save Settings**: Validates all fields inline and saves configuration to `chrome.storage.local`.
- **Clear Cache**: Clears the in-memory session answer cache in the background service worker.

---

## Usage Guide

1. Open the extension popup, configure your provider, API key, and model, and click **Save Settings**.
2. Open an Oracle Academy assessment page (`https://*.oracle.com/*`). A floating control bar appears in the bottom-right corner with:
   - **Answer**: Solves the currently displayed question once.
   - **Auto: OFF / Auto: ON**: Toggles continuous **Auto-run across questions**.
   - **Status indicator**: Shows progress (`Ready`, `Thinking...`, `Selected #...`, `Selected #... (cached)`, `Submitted #...`, or error details).
3. **Manual workflow**: Leave `Auto: OFF` and click **Answer** on each question. Enable **Auto-submit after manual Answer click** in the popup if you want it to click the question's Submit button automatically after **Submit Delay (ms)**.
4. **Automated workflow**: Toggle **Auto: ON** on the floating bar (or check **Auto-run across questions** in the popup). The extension answers the current question, waits **Submit Delay (ms)**, clicks `#quiz-submit`, and continues to the next question.

### Safety Notes

- **Never auto-finishes the exam**: The extension explicitly ignores `#B102388866620266126` (**Complete Assessment**) and will never click it.
- **Final confirmation guard**: Whenever `#assess_title_popup` is visible, pending submissions are cancelled and automation pauses (`Paused: final dialog open`) so you can review and finish manually.
- **Error fail-safe**: If an API, network, or parsing error occurs during Auto-Run, `Auto` is automatically switched back to `OFF`.

---

## Project Structure

```text
oracle-academy-auto-answer/
├── manifest.json     # Chrome/Chromium Manifest V3 configuration
├── lib.js            # Shared UMD helpers: presets, prompt builder, answer parser, settings validation
├── background.js     # Service worker: AbortController timeouts, retry backoff, LRU session cache, API calls
├── content.js        # Page 190 DOM scraper, floating control bar, debounced MutationObserver, safety guards
├── popup.html        # Extension settings UI markup and styling
├── popup.js          # MV3 CSP-safe popup controller and inline validation
├── test.js           # Node.js self-checks and unit tests
├── README.md         # Documentation
├── LICENSE           # MIT License
└── .gitignore        # Excludes secrets, raw captures, archives, OS files, and dependencies
```

---

## Development & Running Tests

No build step or external npm dependencies are required. Requires **Node.js** (v18+ recommended for built-in `fetch` and `Response`).

Run the test suite and syntax checks from the project root:

```bash
node test.js
node --check lib.js
node --check background.js
node --check content.js
node --check popup.js
```

`node test.js` validates `DEFAULT_SETTINGS`, `PROVIDER_PRESETS`, `normalizeEndpoint`, `extractQuestionKey`, `validateSettings`, `buildPrompt`, `parseAnswers`, LRU cache eviction, `AbortController` timeouts, exponential backoff retries, `handleAskAI`, and `manifest.json` integrity.

---

## Contributing

Contributions are welcome! Please follow these guidelines:

1. Keep the extension dependency-free and Manifest V3 CSP-compliant (no inline `<script>` blocks or inline event handlers in HTML).
2. Preserve compatibility with both browser globals and Node.js CommonJS in `lib.js` and `background.js`.
3. Add or update unit tests in `test.js` for any behavioral changes, and ensure `node test.js` and `node --check` pass on all `.js` files before opening a pull request.
4. Never commit API keys, `.env` files, or local test captures (`raw/`).

---

## License

This project is licensed under the [MIT License](LICENSE).
