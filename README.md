# Break My Code

Find the **smallest valid input** that breaks your algorithm before you submit, classify why it failed, and check whether it will hit a Time Limit Exceeded (TLE) verdict at maximum constraints.

## Problem & Audience

Students practicing competitive programming (Codeforces style) and coding interview problems (LeetCode style) often lose points on hidden edge cases, integer overflows, out-of-bounds reads, or slow quadratic loops that pass tiny sample tests.

**Break My Code** is built for first-year CS students and interview/contest programmers who want to stress-test code in **Python, C++, Java, and JavaScript** with real constraint validation, minimal failing counterexamples, progressive hints, complexity analysis, and cross-session mistake tracking.

## How to Try It

1. **Try built-in buggy examples (no Gemini key required):**
   - **Try a buggy example (Python):** `Maximum Pair Sum` — runs completely in your browser via Pyodide and finds the `n = 1` out-of-bounds bug automatically.
   - **Try Java example (Java `class Main`):** `Maximum Pair Sum` — runs compiled Java against OnlineCompiler.io and shrinks to an all-negative counterexample.
   - **Try LeetCode example (Python `class Solution`):** `maxSubArray` — exercises the JSON-per-line LeetCode driver and catches the negative-array `0` initialization bug.
2. **Or test your own problem in 3 steps (`Add code` → `Break it` → `Understand`):**
   - Choose **"I have correct code"** (supply a trusted working solution in any of the 4 languages) **or** **"I have the full question"** (extract constraints, output format, examples, and optional LeetCode signature, confirm rules, and test against a verified brute force).
   - Inspect the unified report: one-sentence verdict, smallest failing case + output difference, 3 progressive hints + optional fix, empirical & AI runtime analysis (`Time Limit` reference line + `speed only` guard when correctness fails), and session charts.

## Local Setup

```bash
npm install
cp .env.example .env
# Fill in your keys inside .env (never commit .env)
npm run dev
```

Run tests, linter, and production build:

```bash
npm test          # Unit & driver tests (mocked Gemini/Judge0)
npm run test:judge0   # Live OnlineCompiler.io/Judge0 verification (all 4 languages)
npm run test:live4b   # Live Gemini + Judge0 end-to-end full-question tests
npm run lint      # Oxlint
npm run build     # TypeScript check + Vite bundle
```

## Environment Variables

Configure these server-side environment variables in `.env` locally or in Vercel Project Settings (never exposed to the browser bundle or error messages):

- `GEMINI_API_KEY` — Google Gemini API key used by `/api/extract`, `/api/plan-tests`, and `/api/coach`.
- `GEMINI_MODEL` — Gemini model name (defaults to `gemini-3.5-flash-lite`).
- `JUDGE0_API_URL` — Judge0-compatible execution endpoint (e.g. OnlineCompiler.io base URL).
- `JUDGE0_API_KEY` — Execution service key (automatically sent as `X-Auth-Token`, or `X-RapidAPI-Key` + `X-RapidAPI-Host` for RapidAPI hosts).

## Data Privacy Notice

When you run AI features or remote execution, your submitted code, constraints, and failing cases are sent server-side to **Google Gemini** (question extraction, generator/validator planning, complexity estimates, and hints) and **OnlineCompiler.io** (compiling and running C++, Java, JavaScript, and timed server runs). Do not submit private or sensitive code.

## Known Limitations

- **Browser Python speed:** Pyodide executes Python cleanly in a sandboxed Web Worker inside your browser, which is slower than a native judge; empirical scaling curves measure growth shape rather than exact server CPU wall-clock time.
- **Approximate memory limits:** The hosted Judge0-compatible runner (`api.onlinecompiler.io`) does not enforce memory caps below 512 MB, so memory usage is surfaced as approximate rather than exact below that threshold.
- **Multi-variable constraints:** Empirical timing probes vary the single primary `sizeParam`; when multiple independent size variables (`n` and `m`) exist, the UI warns you explicitly.
- **Rate and budget caps:** Each `/api` route enforces request size ceilings and per-IP rate limits, and client runs reserve part of the Judge0 session budget for shrinking failing inputs.

## Libraries & AI Tools Used

- **Frontend:** React, TypeScript, Vite, Monaco Editor (`@monaco-editor/react`), Recharts, Framer Motion, Lucide React
- **In-browser sandbox:** Pyodide (`v0.27.2`) Web Worker for Python test generation, input validation, output checkers, and local Python runs
- **Remote execution:** OnlineCompiler.io (Judge0-compatible REST API) via serverless `/api/judge0` proxy
- **AI model:** Google Gemini (`gemini-3.5-flash-lite` default via `generativelanguage.googleapis.com`)
- **Tooling:** Vitest, Oxlint
