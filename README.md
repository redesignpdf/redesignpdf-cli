# RedesignPDF CLI & MCP Server

**One-command PDF toolkit + native MCP Server for AI Agents.**
Fix faded scans (while keeping red/blue stamps vivid), convert PDFs to permanent color-safe dark mode, auto-deskew crooked scans, flatten forms, visually redesign any PDF page via BYOK AI, and assemble **searchable & copyable (`Cmd+F`) OCR PDFs** — straight from your terminal or inside **Claude Desktop, Cursor, Windsurf, Antigravity, and Codex**.

<p align="center">
  <a href="https://redesignpdf.com">
    <img src="https://img.shields.io/badge/Try_Hosted_Cloud_Version_(Zero_Setup)-redesignpdf.com-2563EB?style=for-the-badge" alt="Try RedesignPDF Cloud" />
  </a>
  <img src="https://img.shields.io/badge/License-MIT-10B981?style=for-the-badge" alt="MIT License" />
  <img src="https://img.shields.io/badge/MCP-Native_Stdio_Server-7C3AED?style=for-the-badge" alt="MCP Native Server" />
</p>

> **Want zero setup & 207 curated presets in your browser?** Use the hosted Cloud app in 3 seconds at **[redesignpdf.com](https://redesignpdf.com)**.

---

## Visual Before / After Showcase

Real document pages redesigned while keeping every figure, heading, and table intact:

| API Migration Spec | Principal Resume |
| :---: | :---: |
| ![API Migration Before/After](assets/showcase/01-api-migration.webp) | ![Principal Resume Before/After](assets/showcase/02-principal-resume.webp) |

| Commercial Quote | Release Notes |
| :---: | :---: |
| ![Commercial Quote Before/After](assets/showcase/03-commercial-quote.webp) | ![Release Notes Before/After](assets/showcase/04-release-notes.webp) |

---

## Quick Start

### 1. Install or Run via `npx`

```bash
# Run directly with npx
npx redesignpdf-cli inspect document.pdf

# Or install globally
npm install -g redesignpdf-cli
redesignpdf inspect document.pdf
```

> **System dependencies**: Offline raster tools (`darken`, `dark-mode`, `deskew`, `render`) use `pdftoppm` (`brew install poppler` on macOS, `apt-get install poppler-utils` on Linux). Searchable OCR (`--searchable`) auto-uses native `tesseract` when installed and falls back to `tesseract.js` automatically.

---

### 2. Zero-Key Offline PDF Tools (Free, Local, Instant)

No API key required — everything runs 100% locally on your machine:

```bash
# Diagnose pages, sizes, text layer, scanned status, forms & annotations
redesignpdf inspect invoice.pdf --json

# Darken faded scanned text & whiten gray paper — keeps red/blue stamps vivid!
redesignpdf darken faded-scan.pdf -o crisp.pdf

# Convert any PDF to permanent eye-friendly dark mode (preserves photos & charts)
redesignpdf dark-mode textbook.pdf -o textbook-dark.pdf

# Auto-detect tilt angle and straighten crooked scans
redesignpdf deskew crooked.pdf -o straight.pdf

# Flatten AcroForm fields and strip mutable annotations
redesignpdf flatten signed-form.pdf -o locked.pdf
```

---

### 3. Render → BYOK AI Visual Redesign → Searchable OCR PDF (`Cmd+F`)

`redesignpdf-cli` uses **BYOK (Bring Your Own Key)** for AI page redesign — works with OpenAI, any OpenAI-compatible gateway, or Google Gemini native protocol.

> **Model recommendation**: You can specify **any** image-edit model via `REDESIGNPDF_IMAGE_MODEL`. For **zero-garble text fidelity and crisp layout restoration**, we strongly recommend **`GPTImage2.6`**.

```bash
export REDESIGNPDF_API_KEY="your-api-key"
export REDESIGNPDF_BASE_URL="https://api.openai.com/v1"   # optional: OpenAI, compatible gateway, or Gemini
export REDESIGNPDF_IMAGE_MODEL="GPTImage2.6"              # strongly recommended for best text & layout accuracy

# Option A: Full pipeline in one command (replace only pages 1-2 & embed searchable OCR text!)
redesignpdf redesign report.pdf --pages 1,2 --style "Clean Swiss executive layout with navy accents" --searchable -o report-v2.pdf

# Option B: Step-by-step control (render -> redesign -> assemble with invisible Cmd+F OCR layer)
redesignpdf render report.pdf --pages 1,2 --dpi 200 -o ./pages
redesignpdf redesign ./pages/report-page-01.png --style "Editorial briefing with crisp tables" -o ./pages/p1-new.png
redesignpdf redesign ./pages/report-page-02.png --style "Editorial briefing with crisp tables" -o ./pages/p2-new.png
redesignpdf assemble ./pages/p1-new.png ./pages/p2-new.png --base report.pdf --replace-pages 1,2 --searchable -o report-v2.pdf
```

---

## Native MCP Server Setup (Claude Desktop / Cursor / Windsurf / Antigravity / Codex)

Your AI Agent can automatically chain `pdf_inspect → pdf_render_pages → pdf_redesign_page → pdf_assemble(searchable: true)` from a single natural-language prompt.

### Config File Paths

- **Claude Desktop**: `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) / `%APPDATA%\Claude\claude_desktop_config.json` (Windows)
- **Cursor**: `~/.cursor/mcp.json` (global) or `.cursor/mcp.json` (project)
- **Windsurf**: `~/.codeium/windsurf/mcp_config.json`
- **Codex CLI**: `~/.codex/config.toml`

### Claude Desktop / Cursor / Windsurf / Antigravity (JSON)

**Default (Zero-Key Offline — 7 local PDF tools work immediately):**

```json
{
  "mcpServers": {
    "redesignpdf": {
      "command": "npx",
      "args": ["-y", "redesignpdf-cli", "mcp"]
    }
  }
}
```

**Optional BYOK (unlocks `pdf_redesign_page` — replace with your real API key; `GPTImage2.6` recommended):**

```json
{
  "mcpServers": {
    "redesignpdf": {
      "command": "npx",
      "args": ["-y", "redesignpdf-cli", "mcp"],
      "env": {
        "REDESIGNPDF_API_KEY": "<YOUR_REAL_API_KEY>",
        "REDESIGNPDF_BASE_URL": "https://api.openai.com/v1",
        "REDESIGNPDF_IMAGE_MODEL": "GPTImage2.6"
      }
    }
  }
}
```

### Codex (`~/.codex/config.toml`)

```toml
# Default zero-key offline mode (7 local PDF tools)
[mcp_servers.redesignpdf]
command = "npx"
args = ["-y", "redesignpdf-cli", "mcp"]

# Optional BYOK env block — uncomment and insert your real key to enable pdf_redesign_page (GPTImage2.6 recommended)
# [mcp_servers.redesignpdf.env]
# REDESIGNPDF_API_KEY = "<YOUR_REAL_API_KEY>"
# REDESIGNPDF_BASE_URL = "https://api.openai.com/v1"
# REDESIGNPDF_IMAGE_MODEL = "GPTImage2.6"
```

### Exposed MCP Tools (8 Tools)

| Tool | Offline / BYOK | Description |
| :--- | :---: | :--- |
| `pdf_inspect` | Offline | Inspect page count, dimensions, text layer, scanned heuristic, forms & annotations |
| `pdf_darken_scan` | Offline | Darken faded scan ink & whiten gray paper while preserving red/blue stamps |
| `pdf_dark_mode` | Offline | Permanent eye-friendly dark PDF with color-safe images/charts/stamps |
| `pdf_deskew` | Offline | Auto-detect skew angle (`±15°`) and straighten crooked scanned pages |
| `pdf_flatten` | Offline | Flatten interactive AcroForm fields and strip annotations |
| `pdf_render_pages` | Offline | High-DPI PNG rasterization for selected PDF pages |
| `pdf_redesign_page` | BYOK | AI visual redesign via OpenAI-compatible or Gemini API (`GPTImage2.6` recommended) |
| `pdf_assemble` | Offline | Assemble PNGs back into a PDF, replace specific pages, and overlay `--searchable` OCR text |

---

## Development & Testing

```bash
npm install
npm run typecheck
npm run build
npm test
```

## License

MIT © [RedesignPDF](https://redesignpdf.com)
