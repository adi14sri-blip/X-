// Ximi demo-mode responder.
// Used when no API key is configured (or the user explicitly picks Demo mode).
// It is intentionally transparent: replies are generated from local templates,
// extractive summarisation and a tiny math evaluator — not a language model.

const F = '```';

const FOOTER =
  "\n\n---\n*Demo mode — this reply came from Ximi's built-in offline templates, not a language model. Open **Settings** and connect a Kimi / Moonshot API key for real, open-ended answers.*";

const GREETING_RE =
  /^(hi+|hello+|hey+|yo|hola|namaste|namaskar|salaam|salam|bonjour|good\s+(morning|afternoon|evening)|kaise\s+ho+|kya\s+haal|how\s+are\s+you|thanks?|thank\s+you|dhanyavaad|shukriya)\b[\s!,.?]*$/i;

/* ------------------------------------------------------------------ */
/* Tiny safe math evaluator                                            */
/* ------------------------------------------------------------------ */

function tryMath(raw) {
  let s = String(raw)
    .toLowerCase()
    .trim()
    .replace(/[?=]+\s*$/, '')
    .trim();
  s = s.replace(/^(what\s+is|what's|whats|calculate|compute|solve|evaluate|eval|how\s+much\s+is)\s+/, '');
  s = s
    .replace(/\bplus\b/g, '+')
    .replace(/\bminus\b/g, '-')
    .replace(/\b(times|multiplied\s+by)\b/g, '*')
    .replace(/\bdivided\s+by\b/g, '/');
  s = s.replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-');

  const pct = s.match(/^([\d.]+)\s*%\s*of\s*([\d.]+)$/);
  if (pct) {
    const value = (Number(pct[1]) * Number(pct[2])) / 100;
    return `${pct[1]}% of ${pct[2]} = **${formatNumber(value)}**`;
  }

  s = s.replace(/sqrt\s*\(\s*([\d.]+)\s*\)/g, (_, n) => String(Math.sqrt(Number(n))));
  s = s.replace(/\bpi\b/g, String(Math.PI));

  if (!/^[\d\s+\-*/().%^]+$/.test(s) || !/[+\-*/^%]/.test(s)) return null;
  const expr = s.replace(/\^/g, '**');

  try {
    const value = Function(`"use strict"; return (${expr});`)();
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    return `\`${raw.trim().replace(/[?=]+\s*$/, '')}\` = **${formatNumber(value)}**`;
  } catch {
    return null;
  }
}

function formatNumber(n) {
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toFixed(10)));
}

/* ------------------------------------------------------------------ */
/* Extractive summariser                                               */
/* ------------------------------------------------------------------ */

const STOPWORDS = new Set(
  'the a an and or but if then than that this these those of to in on for with as by at from is are was were be been being it its it\'s they them their we our you your i me my he she his her has have had do does did not no so about into over under can could would should will just also very more most such'.split(
    ' ',
  ),
);

function summarise(input) {
  const clean = input.replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  const sentences = (clean.match(/[^.!?।]+[.!?।]+/g) || []).map((x) => x.trim()).filter((x) => x.length > 20);
  const words = clean.split(/\s+/);
  if (clean.length < 120 && sentences.length <= 1) {
    return [
      '### Summary',
      '',
      `- ${clean}`,
      '',
      `_Original length: ${words.length} words · too short to summarise further._`,
    ].join('\n');
  }

  const freq = new Map();
  for (const w of clean.toLowerCase().match(/[a-z\u0900-\u097F]{3,}/g) || []) {
    if (!STOPWORDS.has(w)) freq.set(w, (freq.get(w) || 0) + 1);
  }
  const score = (sentence) => {
    const ws = sentence.toLowerCase().match(/[a-z\u0900-\u097F]{3,}/g) || [];
    const sum = ws.reduce((acc, w) => acc + (STOPWORDS.has(w) ? 0 : freq.get(w) || 0), 0);
    return sum / Math.max(6, sentence.length);
  };

  const list = sentences.length ? sentences : [clean];
  const picked = list
    .map((s, i) => ({ s, i, sc: score(s) }))
    .sort((a, b) => b.sc - a.sc)
    .slice(0, Math.min(3, list.length))
    .sort((a, b) => a.i - b.i)
    .map((x) => x.s);

  return [
    '### Summary',
    '',
    ...picked.map((p) => `- ${p}`),
    '',
    `**TL;DR:** ${picked[0]}`,
    '',
    `_Original length: ${words.length} words · ${list.length} sentences_`,
  ].join('\n');
}

/* ------------------------------------------------------------------ */
/* Knowledge notes                                                     */
/* ------------------------------------------------------------------ */

const KNOWLEDGE = [
  {
    test: /\b(kimi|moonshot)\b/i,
    body: [
      '### Kimi / Moonshot AI',
      '',
      '**Kimi** is an AI assistant built by **Moonshot AI**. It ships as a web app, mobile apps and a desktop app.',
      '',
      '- **API:** Moonshot exposes an OpenAI-compatible API at `https://api.moonshot.ai/v1` (international) or `https://api.moonshot.cn/v1` (China).',
      '- **Models:** model names change over time — `moonshot-v1-8k`, `moonshot-v1-32k`, `moonshot-v1-128k`, and the `kimi-k2-*` family are common examples. Check your Moonshot console for the exact list available to your key.',
      '- **Protocol:** `POST /chat/completions` with `model`, `messages` and `stream: true` works the same way as OpenAI.',
      '- **Ximi:** this app is an independent, Kimi-inspired assistant UI. It ships no models and no Kimi code — you connect your own key.',
      '',
      'Open **Settings → Kimi API**, paste your key and pick a model to try it.',
    ].join('\n'),
  },
  {
    test: /\b(ai|artificial intelligence|llm|large language model|machine learning|neural network)\b/i,
    body: [
      '### AI, machine learning and LLMs',
      '',
      '**Artificial intelligence (AI)** is the broad field of building software that performs tasks associated with human intelligence. **Machine learning (ML)** is the dominant approach: instead of hand-coding rules, a model learns patterns from data.',
      '',
      '- **Neural network:** layers of simple numeric units whose weights are adjusted during training.',
      '- **Large language model (LLM):** a very large neural network (usually a transformer) trained to predict the next token in text. Chat models are then fine-tuned and aligned to follow instructions.',
      '- **Tokens:** LLMs read and write chunks of text called tokens; cost and context limits are measured in tokens.',
      '- **Context window:** how much text (conversation + files) the model can consider at once.',
      '- **Hallucination:** models can produce fluent but wrong statements, so verify important facts.',
      '',
      'An LLM API call looks roughly like this:',
      '',
      `${F}json`,
      '{',
      '  "model": "kimi-k2-turbo-preview",',
      '  "messages": [',
      '    { "role": "system", "content": "You are a helpful assistant." },',
      '    { "role": "user", "content": "Explain tokenization in one sentence." }',
      '  ],',
      '  "stream": true',
      '}',
      F,
    ].join('\n'),
  },
  {
    test: /\b(api|rest|restful|endpoint|webhook)\b/i,
    body: [
      '### APIs at a glance',
      '',
      'An **API (Application Programming Interface)** is a contract that lets one program use another. A **REST API** typically exchanges JSON over HTTP and uses URLs for resources and HTTP verbs for actions.',
      '',
      '| Verb | Typical purpose | Example |',
      '| --- | --- | --- |',
      '| `GET` | Read a resource | `GET /api/chats` |',
      '| `POST` | Create or trigger | `POST /api/chat` |',
      '| `PUT` / `PATCH` | Replace / partially update | `PATCH /api/chats/42` |',
      '| `DELETE` | Remove | `DELETE /api/chats/42` |',
      '',
      '- **Status codes:** 2xx success, 3xx redirect, 4xx client error (401 unauthenticated, 403 forbidden, 404 missing, 429 rate limited), 5xx server error.',
      '- **Authentication:** often a bearer token in the `Authorization` header. Never commit keys to source control.',
      '- **Streaming:** SSE (`text/event-stream`) lets servers push tokens as they are generated, which is how chat apps type out answers.',
      '- **Webhook:** a reverse API call — the server sends you an HTTP POST when an event happens.',
    ].join('\n'),
  },
  {
    test: /\b(https?|tls|ssl|encryption in transit)\b/i,
    body: [
      '### HTTP and HTTPS',
      '',
      '**HTTP** is the request/response protocol of the web. **HTTPS** is HTTP carried over **TLS**, which provides encryption, integrity and server authentication.',
      '',
      '1. **TCP connection:** the client opens a connection to the server (usually port 443 for HTTPS).',
      '2. **TLS handshake:** client and server agree on keys (via certificates and a key exchange such as ECDHE) and verify the server certificate against trusted authorities.',
      '3. **Encrypted HTTP:** the request (`GET /path`, headers, body) and response travel inside the TLS tunnel.',
      '4. **Teardown:** either side closes the connection, or it is reused via keep-alive/HTTP2.',
      '',
      'HTTPS protects data **in transit**. It does not hide what you send from the server operator, and it does not protect data at rest by itself.',
    ].join('\n'),
  },
  {
    test: /\bdns\b|domain name system/i,
    body: [
      '### DNS — the internet\'s phone book',
      '',
      '**DNS (Domain Name System)** translates human-friendly hostnames like `api.moonshot.ai` into IP addresses that routers can reach.',
      '',
      'A typical lookup walks a hierarchy:',
      '',
      '1. **Stub resolver** on your machine checks its cache and asks a recursive resolver.',
      '2. **Recursive resolver** asks a **root** server, which points to the **TLD** servers (`.ai`).',
      '3. The TLD servers point to the domain\'s **authoritative nameservers**.',
      '4. The authoritative server returns the record — e.g. an `A` record (IPv4) or `AAAA` record (IPv6).',
      '',
      '- **TTL:** how long resolvers may cache a record.',
      '- **CNAME / ALIAS:** point one name at another.',
      '- **TXT:** arbitrary text, often used for domain verification (SPF, DKIM, etc.).',
      '',
      'Common commands: `dig api.moonshot.ai`, `nslookup example.com`, `dscacheutil -q host -a name example.com` on macOS.',
    ].join('\n'),
  },
  {
    test: /closure|event loop|hoist|async\s+await|promise/i,
    body: [
      '### JavaScript: closures, the event loop, and async/await',
      '',
      '**Closure:** a function remembers the variables of the scope where it was created, even after that scope has returned.',
      '',
      `${F}js`,
      'function makeCounter() {',
      '  let count = 0;',
      '  return () => ++count; // closes over `count`',
      '}',
      'const next = makeCounter();',
      'next(); // 1',
      'next(); // 2',
      F,
      '',
      '**Event loop:** JavaScript runs one call stack at a time. Slow work (timers, network, I/O) is handed to the host; callbacks are queued as macrotasks, while resolved promise callbacks run as microtasks before the next macrotask.',
      '',
      '**Promises and async/await:** a `Promise` represents a value that will arrive later. `await` pauses inside an `async` function until the promise settles, without blocking the thread.',
      '',
      `${F}js`,
      'async function load(url) {',
      '  const res = await fetch(url);',
      '  if (!res.ok) throw new Error(`HTTP ${res.status}`);',
      '  return res.json();',
      '}',
      F,
      '',
      'Use `try/catch` around `await` to handle rejections, and `Promise.all([...])` to run independent requests in parallel.',
    ].join('\n'),
  },
  {
    test: /\b(react|jsx|hooks?|usestate|useeffect)\b/i,
    body: [
      '### React in 60 seconds',
      '',
      '**React** is a JavaScript library for building user interfaces from **components** — functions that return JSX and re-render when their state or props change.',
      '',
      '- **Props:** read-only inputs passed from a parent.',
      '- **State:** data owned by a component via `useState`; calling the setter schedules a re-render.',
      '- **`useEffect`:** runs side effects (subscriptions, fetching) after render. The dependency array controls when it re-runs; return a cleanup function to undo the effect.',
      '- **Keys:** give list items stable `key` props so React can match elements between renders.',
      '- **Rules of hooks:** call hooks only at the top level of components or custom hooks, never inside loops or conditions.',
      '',
      `${F}jsx`,
      'import { useEffect, useState } from "react";',
      '',
      'export default function Clock() {',
      '  const [now, setNow] = useState(() => new Date());',
      '  useEffect(() => {',
      '    const id = setInterval(() => setNow(new Date()), 1000);',
      '    return () => clearInterval(id); // cleanup',
      '  }, []);',
      '  return <p>{now.toLocaleTimeString()}</p>;',
      '}',
      F,
    ].join('\n'),
  },
  {
    test: /\b(python|pip|venv|pandas|numpy)\b/i,
    body: [
      '### Python essentials',
      '',
      '**Python** is a readable, dynamically typed language widely used for scripting, data work, automation and backend services.',
      '',
      '- **Environments:** create an isolated one with `python3 -m venv .venv && source .venv/bin/activate`, then install packages with `pip install <name>`.',
      '- **Data types:** `int`, `float`, `str`, `bool`, `list`, `tuple`, `dict`, `set`; `None` is the null value.',
      '- **Comprehensions:** `[x * 2 for x in items if x > 0]` builds a list in one expression.',
      '- **Functions:** `def name(args) -> ReturnType:`; keyword and default arguments are common.',
      '- **Errors:** raise and catch exceptions with `try` / `except` / `finally`.',
      '- **Modules:** `pathlib` for paths, `json` for JSON, `csv` for CSV, `datetime` for dates, `re` for regular expressions, `requests`/`httpx` for HTTP.',
      '',
      `${F}python`,
      'from pathlib import Path',
      'import json',
      '',
      'def load_config(path: str | Path) -> dict:',
      '    return json.loads(Path(path).read_text(encoding="utf-8"))',
      '',
      'if __name__ == "__main__":',
      '    print(load_config("config.json"))',
      F,
    ].join('\n'),
  },
  {
    test: /\b(docker|container|dockerfile|docker compose)\b/i,
    body: [
      '### Docker and containers',
      '',
      'A **container** packages an application with its dependencies into an isolated, reproducible unit that shares the host OS kernel. **Docker** is the most common tooling around containers.',
      '',
      '- **Image:** a read-only template built from a `Dockerfile` (base image → dependencies → copy code → command).',
      '- **Container:** a running instance of an image.',
      '- **Volume:** persistent storage that survives container restarts.',
      '- **Layer cache:** each Dockerfile instruction creates a layer; copy dependency manifests before source code so installs are cached.',
      '- **Compose:** defines multi-container apps (e.g. app + database) in `docker-compose.yml`.',
      '',
      `${F}dockerfile`,
      'FROM node:22-alpine',
      'WORKDIR /app',
      'COPY package.json ./',
      'RUN npm ci --omit=dev',
      'COPY . .',
      'EXPOSE 3000',
      'CMD ["node", "server.mjs"]',
      F,
    ].join('\n'),
  },
  {
    test: /\b(kubernetes|k8s|kubectl|pod|helm)\b/i,
    body: [
      '### Kubernetes basics',
      '',
      '**Kubernetes (K8s)** orchestrates containers across a cluster of machines: it schedules them, restarts failed ones, scales them and routes traffic to them.',
      '',
      '- **Pod:** the smallest deployable unit — one or more containers sharing network and storage.',
      '- **Deployment:** declares the desired state for stateless pods (image, replicas, rollout strategy).',
      '- **Service:** a stable virtual IP/DNS name that load-balances across matching pods.',
      '- **Ingress / Gateway:** HTTP(S) routing from outside the cluster to services.',
      '- **ConfigMap / Secret:** configuration and sensitive values injected into pods.',
      '- **Namespace:** logical partition of cluster resources.',
      '',
      'Every object is declarative YAML applied with `kubectl apply -f file.yaml`; controllers continuously reconcile actual state toward the desired state.',
    ].join('\n'),
  },
  {
    test: /\b(git|github|version control|merge conflict|rebase)\b/i,
    body: [
      '### Git essentials',
      '',
      '**Git** is a distributed version control system that records snapshots (commits) of a project as a graph.',
      '',
      '- **Commit:** an immutable snapshot with an author, message and parent commit(s).',
      '- **Branch:** a movable pointer to a commit; the default branch is usually `main`.',
      '- **Merge:** joins two histories with a merge commit. **Rebase:** replays your commits on top of another base for a linear history — avoid rebasing commits others already pulled.',
      '- **Remote:** another copy of the repo, usually `origin` on GitHub. `git fetch` downloads; `git pull` fetches and integrates; `git push` uploads.',
      '- **Conflict:** Git cannot auto-merge overlapping edits; resolve the markers, `git add` the file, then continue the merge/rebase.',
      '',
      `${F}bash`,
      'git switch -c feature/awesome   # create a branch',
      'git add -A && git commit -m "Add awesome feature"',
      'git push -u origin feature/awesome',
      F,
      '',
      'Useful rescue commands: `git status`, `git log --oneline --graph`, `git diff`, `git restore --staged <file>`, `git stash`.',
    ].join('\n'),
  },
  {
    test: /\brecursion\b|recursive/i,
    body: [
      '### Recursion',
      '',
      '**Recursion** is when a function solves a problem by calling itself on smaller inputs. Every recursive function needs a **base case** (when to stop) and a **recursive step** (how to get closer to the base case).',
      '',
      `${F}python`,
      'def factorial(n: int) -> int:',
      '    if n <= 1:            # base case',
      '        return 1',
      '    return n * factorial(n - 1)   # recursive step',
      F,
      '',
      '- **Call stack:** each call uses a stack frame; too-deep recursion raises `RecursionError` / stack overflow.',
      '- **Memoisation:** cache results of repeated subproblems (e.g. `functools.lru_cache`) to turn slow recursive solutions into fast dynamic programming.',
      '- **Recursion vs iteration:** recursion is often clearer for trees, graphs and divide-and-conquer; iteration avoids stack overhead.',
    ].join('\n'),
  },
  {
    test: /\b(oop|object[- ]oriented|class|inheritance|polymorphism|encapsulation)\b/i,
    body: [
      '### Object-oriented programming (OOP)',
      '',
      '**OOP** organises code around objects that bundle data (state) with behaviour (methods).',
      '',
      '- **Encapsulation:** hide internal details behind a public interface so invariants stay valid.',
      '- **Abstraction:** model only what matters for the problem.',
      '- **Inheritance:** derive a specialised class from a more general one, reusing and overriding behaviour.',
      '- **Polymorphism:** the same call works on different types (subclasses or interfaces); the right implementation is chosen at runtime.',
      '- **Composition:** building objects out of other objects — often preferred over deep inheritance hierarchies.',
      '',
      'Textbooks often mention SOLID: single responsibility, open/closed, Liskov substitution, interface segregation, dependency inversion.',
    ].join('\n'),
  },
  {
    test: /\b(sql|database|select|join|primary key|foreign key|index)\b/i,
    body: [
      '### SQL and relational databases',
      '',
      '**SQL** is the query language for relational databases, which store data in tables of rows and columns.',
      '',
      '- **Primary key:** uniquely identifies a row. **Foreign key:** references a row in another table and enforces referential integrity.',
      '- **JOIN:** combines rows from tables by a related column — `INNER` keeps matches, `LEFT` keeps all left rows.',
      '- **`WHERE` vs `HAVING`:** `WHERE` filters rows before grouping; `HAVING` filters groups after `GROUP BY`.',
      '- **Index:** a sorted structure (usually B-tree) that speeds up lookups at the cost of extra writes and storage.',
      '- **Transactions:** group statements so they either all commit or all roll back (`BEGIN` … `COMMIT` / `ROLLBACK`).',
      '',
      `${F}sql`,
      'SELECT c.name, COUNT(o.id) AS orders',
      'FROM customers AS c',
      'LEFT JOIN orders AS o ON o.customer_id = c.id',
      'WHERE c.created_at >= \'2026-01-01\'',
      'GROUP BY c.name',
      'ORDER BY orders DESC',
      'LIMIT 10;',
      F,
    ].join('\n'),
  },
  {
    test: /\b(blockchain|bitcoin|ethereum|smart contract|crypto(currency)?)\b/i,
    body: [
      '### Blockchain basics',
      '',
      'A **blockchain** is an append-only ledger replicated across many nodes. Blocks contain transactions and a cryptographic hash of the previous block, so rewriting history would require redoing enormous work across the network.',
      '',
      '- **Consensus:** proof of work (compute-heavy mining) or proof of stake (validators lock tokens) decide who adds the next block.',
      '- **Public-key cryptography:** wallets sign transactions with a private key; the network verifies with the public key/address.',
      '- **Smart contracts:** programs deployed on-chain (e.g. Ethereum) that execute deterministically when called.',
      '- **Trade-offs:** transparency and tamper resistance versus throughput, cost, privacy and complexity. Not every application needs a blockchain — a normal database is usually simpler.',
    ].join('\n'),
  },
  {
    test: /\b(quantum (computing|computer|qubit)|qubit)\b/i,
    body: [
      '### Quantum computing',
      '',
      'A classical bit is 0 or 1. A **qubit** can be in a superposition of both, and multiple qubits can be **entangled** so their joint state cannot be described independently.',
      '',
      '- **Superposition:** quantum algorithms manipulate amplitudes over many basis states at once.',
      '- **Interference:** algorithms amplify correct answers and cancel wrong ones; measurement collapses a qubit to a definite outcome.',
      '- **Decoherence:** qubits lose their state due to noise, so error correction is a major engineering challenge.',
      '- **Known use cases:** factoring large numbers (Shor), unstructured search (Grover), and simulation of quantum chemistry/materials. For most everyday software, classical computers remain the right tool.',
    ].join('\n'),
  },
  {
    test: /\b(electron|chromium|node(\.js)?|v8)\b/i,
    body: [
      '### Electron, Node.js and Chromium',
      '',
      '**Electron** builds desktop apps from web technology. Each Electron app combines:',
      '',
      '- **Chromium:** renders the UI windows (the renderer process).',
      '- **Node.js:** gives the main process filesystem, networking and OS access.',
      '- **Preload scripts + IPC:** a controlled bridge between renderer and main process, ideally with `contextIsolation` on and a narrow `contextBridge` API.',
      '',
      'Application code typically lives in an **asar** archive (`app.asar`) containing `package.json`, the main-process bundle and renderer assets.',
      '',
      '**Node.js** is a JavaScript runtime built on V8 with an event loop and non-blocking I/O. **V8** is the JavaScript engine that JIT-compiles JS to machine code.',
      '',
      '**Ximi** itself is a plain Node.js server plus a dependency-free browser UI — no Electron required.',
    ].join('\n'),
  },
  {
    test: /\breverse\s+engineering\b|\bdisassembl|\bdecompil|\bghidra\b|\bbinary analysis\b/i,
    body: [
      '### Reverse engineering & binary analysis',
      '',
      '**Reverse engineering** is the process of understanding how a program works without its source code, usually for interoperability, security research, malware analysis or debugging.',
      '',
      '1. **Reconnaissance:** identify file types, architectures, signing and packing (`file`, `codesign -dv`, `otool -L` on macOS; `strings`).',
      '2. **Static analysis:** disassemble and decompile with tools such as **Ghidra**, IDA or Binary Ninja. Ghidra headless (`analyzeHeadless`) can batch-analyze binaries and export functions, imports, strings and pseudocode.',
      '3. **Dynamic analysis:** observe runtime behaviour with debuggers (`lldb`), tracers (`dtrace`, `strace`) or sandboxed VMs.',
      '4. **Higher-level code:** Electron and similar apps often keep logic in JavaScript bundles (e.g. inside `app.asar`), which can be inspected statically.',
      '',
      'Always work within the law and the target\'s licence; document findings rather than redistributing proprietary code.',
    ].join('\n'),
  },
  {
    test: /\b(encryption|cryptography|aes|rsa|hash(ing)?|sha-?256|password)\b/i,
    body: [
      '### Encryption, hashing and passwords',
      '',
      '- **Symmetric encryption (AES):** one shared key encrypts and decrypts. Fast; used for bulk data. Modes like GCM add authentication.',
      '- **Asymmetric encryption (RSA, ECC):** a public key encrypts/verifies and a private key decrypts/signs. Used for key exchange, signatures and certificates.',
      '- **Hashing (SHA-256, SHA-3):** one-way fingerprint of data. Used for integrity, not secrecy.',
      '- **Password storage:** never encrypt or fast-hash passwords. Use a slow, salted KDF such as **argon2id**, **scrypt** or **bcrypt**.',
      '- **TLS** combines these: certificates (signatures) authenticate the server, ECDHE agrees on a session key, AES-GCM encrypts traffic.',
      '',
      'Rule of thumb: don\'t invent your own crypto scheme — use vetted libraries and protocols.',
    ].join('\n'),
  },
  {
    test: /\b(cloud computing|aws|azure|gcp|serverless)\b/i,
    body: [
      '### Cloud computing',
      '',
      '**Cloud computing** rents computing resources on demand instead of owning hardware. Service models:',
      '',
      '- **IaaS:** virtual machines, storage, networking (you manage the OS and up).',
      '- **PaaS:** managed runtimes and databases (you deploy code and data).',
      '- **SaaS:** finished applications used over the web.',
      '- **Serverless / FaaS:** event-driven functions that scale to zero; you pay per invocation and are billed for compute time.',
      '',
      'Core building blocks across AWS, Azure and Google Cloud: compute (VMs/containers/functions), object storage, managed databases, queues, private networking, identity & access management, and observability. Design for failure and automate infrastructure with tools like Terraform.',
    ].join('\n'),
  },
];

/* ------------------------------------------------------------------ */
/* Code templates                                                      */
/* ------------------------------------------------------------------ */

function detectLanguage(t) {
  const has = (re) => re.test(t);
  if (has(/\breact\b|\bjsx\b/)) return 'react';
  if (has(/\btypescript\b|\bts\b/)) return 'typescript';
  if (has(/\bpython\b|\bpip\b|\bpandas\b|\bflask\b|\bdjango\b/)) return 'python';
  if (has(/\bjavascript\b|\bnode(\.js)?\b|\bnpm\b|\bexpress\b/)) return 'javascript';
  if (has(/\bhtml\b|\bweb ?page\b|\bwebpage\b/)) return 'html';
  if (has(/\bcss\b|\bdiv\b|\btailwind\b|\bflexbox\b/)) return 'css';
  if (has(/\bsql\b|\bselect\b.*\bfrom\b|\bquery\b/)) return 'sql';
  if (has(/\bbash\b|\bshell\b|\bsh\b|\bzsh\b/)) return 'bash';
  if (has(/\bregex\b|\bregular expression\b/)) return 'regex';
  if (has(/\bjava\b(?!script)/)) return 'java';
  if (has(/\bgolang\b|\bgo\b/)) return 'go';
  if (has(/\brust\b|\bcargo\b/)) return 'rust';
  if (has(/\bc\+\+\b|\bcpp\b|\bc\b/)) return 'cpp';
  return null;
}

function codeReply(text, lang) {
  const t = text.toLowerCase();
  const code = (language, body, note) => {
    const intro = note || `Here's a ${language} example based on your request:`;
    return `${intro}\n\n${F}${language === 'regex' ? 'js' : language}\n${body.join('\n')}\n${F}\n\n### Notes\n\n- Adjust names, paths and values to fit your project.\n- In Demo mode I can only return pre-written templates — connect a Kimi API key in **Settings** to generate code tailored to your exact requirements.`;
  };

  if (lang === 'python') {
    if (/rename|batch|file.*prefix|organi[sz]e/.test(t)) {
      return code(
        'python',
        [
          'from pathlib import Path',
          '',
          'folder = Path("~/Downloads").expanduser()',
          'prefix = "vacation_"',
          '',
          'for index, path in enumerate(sorted(folder.glob("*.jpg")), start=1):',
          '    new_name = f"{prefix}{index:03d}{path.suffix.lower()}"',
          '    path.rename(path.with_name(new_name))',
          '',
          'print("Renamed files in", folder)',
        ],
        'Here\'s a Python script that renames every `.jpg` in a folder to `vacation_001.jpg`, `vacation_002.jpg`, …:',
      );
    }
    if (/\bcsv\b|excel|spreadsheet/.test(t)) {
      return code(
        'python',
        [
          'import csv',
          '',
          'with open("data.csv", newline="", encoding="utf-8") as f:',
          '    rows = list(csv.DictReader(f))',
          '',
          'print(f"{len(rows)} rows")',
          'for row in rows[:5]:',
          '    print(row)',
        ],
        'Here\'s how to read a CSV file with Python\'s built-in `csv` module:',
      );
    }
    if (/scrape|scraper|crawl|beautifulsoup|requests/.test(t)) {
      return code(
        'python',
        [
          'import requests',
          'from bs4 import BeautifulSoup',
          '',
          'url = "https://example.com"',
          'html = requests.get(url, timeout=10).text',
          'soup = BeautifulSoup(html, "html.parser")',
          '',
          'for link in soup.select("a"):',
          '    print(link.get_text(strip=True), "->", link.get("href"))',
        ],
        'Here\'s a minimal Python scraper. Install the libraries first with `pip install requests beautifulsoup4`:',
      );
    }
    if (/flask|api|server|web ?app|fastapi/.test(t)) {
      return code(
        'python',
        [
          'from flask import Flask, jsonify, request',
          '',
          'app = Flask(__name__)',
          '',
          '@app.get("/api/hello")',
          'def hello():',
          '    name = request.args.get("name", "world")',
          '    return jsonify(message=f"Hello, {name}!")',
          '',
          'if __name__ == "__main__":',
          '    app.run(port=5000, debug=True)',
        ],
        'Here\'s a tiny JSON API with Flask (`pip install flask`):',
      );
    }
    if (/read|write|file|log/.test(t)) {
      return code(
        'python',
        [
          'from pathlib import Path',
          '',
          'path = Path("notes.txt")',
          'path.write_text("Hello from Ximi!\\n", encoding="utf-8")',
          '',
          'print(path.read_text(encoding="utf-8"))',
        ],
        'Here\'s the modern way to read and write text files with `pathlib` + `utf-8`:',
      );
    }
    return code(
      'python',
      [
        'def greet(name: str) -> str:',
        '    """Return a friendly greeting."""',
        '    return f"Hello, {name}!"',
        '',
        'if __name__ == "__main__":',
        '    print(greet("Ximi"))',
      ],
      'Here\'s a clean Python function template:',
    );
  }

  if (lang === 'javascript') {
    if (/debounce|throttle/.test(t)) {
      return code('javascript', [
        'function debounce(fn, delay = 300) {',
        '  let timer;',
        '  return (...args) => {',
        '    clearTimeout(timer);',
        '    timer = setTimeout(() => fn(...args), delay);',
        '  };',
        '}',
        '',
        '// usage',
        'const onSearch = debounce((query) => console.log("search:", query), 400);',
      ]);
    }
    if (/express|server|route|endpoint/.test(t)) {
      return code(
        'javascript',
        [
          'import express from "express";',
          '',
          'const app = express();',
          'app.use(express.json());',
          '',
          'app.get("/api/hello", (req, res) => {',
          '  res.json({ message: `Hello, ${req.query.name || "world"}!` });',
          '});',
          '',
          'app.listen(3000, () => console.log("http://localhost:3000"));',
        ],
        'Here\'s a minimal Express API (`npm install express`):',
      );
    }
    if (/fetch|api|request|http|json/.test(t)) {
      return code(
        'javascript',
        [
          'async function getJSON(url, options = {}) {',
          '  const res = await fetch(url, {',
          '    ...options,',
          '    headers: { "Content-Type": "application/json", ...(options.headers || {}) },',
          '  });',
          '  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);',
          '  return res.json();',
          '}',
          '',
          'const data = await getJSON("/api/items");',
          'console.log(data);',
        ],
        'Here\'s a small `fetch` helper with proper error handling:',
      );
    }
    return code(
      'javascript',
      [
        'export function sum(numbers) {',
        '  return numbers.reduce((total, n) => total + n, 0);',
        '}',
        '',
        'console.log(sum([1, 2, 3, 4])); // 10',
      ],
      'Here\'s a small modern JavaScript example:',
    );
  }

  if (lang === 'react') {
    return code(
      'jsx',
      [
        'import { useState } from "react";',
        '',
        'export default function Counter() {',
        '  const [count, setCount] = useState(0);',
        '',
        '  return (',
        '    <div className="counter">',
        '      <p>Count: {count}</p>',
        '      <button onClick={() => setCount((c) => c + 1)}>+1</button>',
        '      <button onClick={() => setCount(0)}>Reset</button>',
        '    </div>',
        '  );',
        '}',
      ],
      'Here\'s a React function component with `useState`:',
    );
  }

  if (lang === 'typescript') {
    return code('typescript', [
      'type User = { id: number; name: string };',
      '',
      'function greet(user: User): string {',
      '  return `Hello, ${user.name}!`;',
      '}',
      '',
      'console.log(greet({ id: 1, name: "Ximi" }));',
    ]);
  }

  if (lang === 'html') {
    return code('html', [
      '<!doctype html>',
      '<html lang="en">',
      '<head>',
      '  <meta charset="utf-8" />',
      '  <meta name="viewport" content="width=device-width, initial-scale=1" />',
      '  <title>My page</title>',
      '</head>',
      '<body>',
      '  <h1>Hello, Ximi!</h1>',
      '  <script>',
      '    console.log("Page loaded");',
      '  </script>',
      '</body>',
      '</html>',
    ]);
  }

  if (lang === 'css') {
    if (/center|centre/.test(t)) {
      return code(
        'css',
        ['.parent {', '  display: grid;', '  place-items: center;', '  min-height: 100vh;', '}', '', '.child {', '  max-width: 640px;', '}'],
        'Here\'s the shortest reliable way to centre a block both horizontally and vertically:',
      );
    }
    return code('css', [
      '.card {',
      '  display: grid;',
      '  gap: 12px;',
      '  padding: 20px;',
      '  border: 1px solid #e5e7eb;',
      '  border-radius: 16px;',
      '  box-shadow: 0 10px 30px rgb(0 0 0 / 8%);',
      '}',
    ]);
  }

  if (lang === 'sql') {
    return code('sql', [
      'SELECT u.id, u.name, COUNT(o.id) AS order_count',
      'FROM users AS u',
      'LEFT JOIN orders AS o ON o.user_id = u.id',
      'WHERE u.created_at >= \'2026-01-01\'',
      'GROUP BY u.id, u.name',
      'ORDER BY order_count DESC',
      'LIMIT 10;',
    ]);
  }

  if (lang === 'bash') {
    return code('bash', [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      '',
      'for file in *.log; do',
      '  [ -e "$file" ] || continue',
      '  gzip -f "$file"',
      'done',
      'echo "Compressed logs"',
    ]);
  }

  if (lang === 'regex') {
    return code(
      'regex',
      [
        'const EMAIL_RE = /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/;',
        'console.log(EMAIL_RE.test("hello@example.com")); // true',
        'console.log(EMAIL_RE.test("not-an-email"));     // false',
      ],
      'Here\'s a practical (deliberately simple) email regex in JavaScript:',
    );
  }

  if (lang === 'java') {
    return code('java', [
      'public class Main {',
      '    public static void main(String[] args) {',
      '        System.out.println("Hello, Ximi!");',
      '    }',
      '}',
    ]);
  }

  if (lang === 'go') {
    return code('go', ['package main', '', 'import "fmt"', '', 'func main() {', '\tfmt.Println("Hello, Ximi!")', '}']);
  }

  if (lang === 'rust') {
    return code('rust', ['fn main() {', '    println!("Hello, Ximi!");', '}']);
  }

  if (lang === 'cpp') {
    return code('cpp', ['#include <iostream>', '', 'int main() {', '    std::cout << "Hello, Ximi!\\n";', '    return 0;', '}']);
  }

  return null;
}

/* ------------------------------------------------------------------ */
/* Creative & idea templates                                           */
/* ------------------------------------------------------------------ */

function poemReply(text) {
  const topic =
    text
      .replace(/^.*?\b(poem|poetry|haiku|verse|shayari|song|story|essay|paragraph)\b\s*(about|on|for)?\s*/i, '')
      .replace(/[.!?]+$/, '')
      .trim() || 'the quiet morning';
  return [
    `### A short poem about ${topic}`,
    '',
    `${topic.charAt(0).toUpperCase() + topic.slice(1)} —`,
    'soft as a thought that has just begun,',
    'carried on light through an open window,',
    'turning the ordinary into sun.',
    '',
    'It waits in the margin of every hour,',
    'patient and small, yet impossibly wide;',
    'whoever pauses to look will find it',
    'walking quietly by their side.',
    '',
    '_Written from a small built-in template. For a poem about something specific, connect a real model in Settings._',
  ].join('\n');
}

function jokeReply() {
  const jokes = [
    'Why do programmers prefer dark mode?\n\nBecause light attracts bugs. 🐛',
    'There are only 10 kinds of people in the world: those who understand binary and those who don\'t.',
    'Why did the developer go broke?\n\nBecause they used up all their cache.',
    'A SQL query walks into a bar, approaches two tables and asks: *"Mind if I join you?"*',
    'Why was the JavaScript developer sad?\n\nBecause they didn\'t Node how to Express themselves.',
  ];
  return `### Here's one for you\n\n${jokes[Math.floor(Math.random() * jokes.length)]}\n\n*Want fresh jokes? Connect a Kimi API key in Settings.*`;
}

function ideasReply(text) {
  const topic =
    text
      .replace(/^.*?\b(ideas?|suggestions?|brainstorm|names?)\b\s*(for|about|on)?\s*/i, '')
      .replace(/[.!?]+$/, '')
      .trim() || 'your project';
  return [
    `### Five angles on ${topic}`,
    '',
    '1. **Start tiny.** Pick the smallest version that delivers value in one sitting and ship it first.',
    '2. **Flip the default.** Ask what everyone else assumes and try the opposite for a day.',
    `3. **Borrow from another field.** How would a teacher, an editor or a game designer approach ${topic}?`,
    '4. **Remove a step.** Find the most annoying part of the current workflow and delete it entirely.',
    '5. **Make it shareable.** Turn the result into something a friend can try in under a minute.',
    '',
    '_These are generic creative prompts from Demo mode. Connect a real model for specific, researched ideas._',
  ].join('\n');
}

/* ------------------------------------------------------------------ */
/* Main entry                                                          */
/* ------------------------------------------------------------------ */

function capabilitiesReply() {
  return [
    "### What I can do right now (Demo mode)",
    '',
    'In Demo mode I run entirely offline using built-in templates. I can:',
    '',
    '- **Do arithmetic** — e.g. `what is 15% of 240` or `(12 + 8) * 3`',
    '- **Summarise** text you paste (extractive summary, no network needed)',
    '- **Explain common topics** — AI, APIs, HTTPS, DNS, JavaScript, React, Python, Docker, Kubernetes, Git, SQL, recursion, OOP, blockchain, quantum computing, Electron, cryptography, cloud and more',
    '- **Return starter code** in Python, JavaScript, React, TypeScript, HTML, CSS, SQL, Bash, Java, Go, Rust, C++ and regex',
    '- **Write a short poem, tell a programming joke, or brainstorm generic ideas**',
    '',
    '### What needs a real model',
    '',
    'Open-ended conversation, translation, debugging your own code, current events, deep analysis — all of that needs an LLM. Open **Settings → Kimi API**, paste a Moonshot (or OpenAI-compatible) key and choose a model. Ximi streams the answer token by token, just like Kimi.',
    '',
    '> Tip: press `Ctrl/⌘ + K` to start a new chat, or attach text files with the paperclip button.',
  ].join('\n');
}

function aboutReply() {
  return [
    "### Hi, I'm Ximi",
    '',
    '**Ximi** is a Kimi-inspired AI chat workspace: a clean sidebar of conversations, streaming answers, Markdown with syntax-highlighted code blocks, file attachments and a settings panel for connecting your own model.',
    '',
    '- **Name:** Ximi (an independent project, not affiliated with Moonshot AI)',
    '- **Runs on:** a zero-dependency Node.js server + a vanilla browser UI',
    '- **Models:** any OpenAI-compatible chat completions endpoint — Moonshot / Kimi, OpenAI, or a custom base URL',
    '- **Privacy:** chats live in your browser\'s local storage; API keys stay in this browser and are only forwarded by your own Ximi server to the provider you choose',
    '',
    'Right now I\'m in **Demo mode** (no API key configured), so answers come from local templates. Add a key in **Settings** to unlock a real model.',
  ].join('\n');
}

export function buildDemoReply(messages) {
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  const text = String(lastUser?.content || '').trim();

  if (!text) {
    return "Send me a message and I'll do my best — or open **Settings** to connect a Kimi API key for real answers.";
  }

  const lower = text.toLowerCase();

  if (text.length <= 48 && GREETING_RE.test(lower)) {
    return [
      "Hi! 👋 I'm **Ximi**, your AI assistant.",
      '',
      "I'm running in **Demo mode** right now — replies come from built-in offline templates rather than a large language model. To unlock real, open-ended answers, open **Settings → Kimi API**, paste a Moonshot API key and pick a model.",
      '',
      'Things you can try immediately:',
      '',
      '- `Explain how HTTPS works in simple terms`',
      '- `Write a Python script to rename all JPG files in a folder`',
      '- `What is 15% of 240?`',
      '- `Summarize: <paste an article>`',
      '- `What can you do?`',
    ].join('\n');
  }

  if (/^(thanks|thank you|thx|dhanyavaad|shukriya|great|awesome|nice|cool)\b/i.test(lower) && text.length < 60) {
    return "You're welcome! 😊 Ask me anything else — or connect a Kimi API key in **Settings** for full-power answers.";
  }

  if (/\b(who are you|what are you|about ximi|about you|tum kaun|kaun ho)\b/i.test(lower)) {
    return aboutReply();
  }

  if (/\b(what can you do|what do you do|capabilities|features|help me|how (do|can) (i|you) use|kya kar sakte)\b/i.test(lower)) {
    return capabilitiesReply();
  }

  const math = tryMath(text);
  if (math) return math;

  if (/\b(summar(y|ise|ize|ising|izing)|tl;?dr|key points|main points|saar|सारांश)\b/i.test(lower)) {
    const body = text
      .replace(/^.*?\b(summar(y|ise|ize|ising|izing)|tl;?dr|key points|main points|saar|सारांश)\b[^:：\n]*[:：]?\s*/i, '')
      .trim();
    const summary = summarise(body);
    if (!summary) {
      return 'Paste the text you\'d like summarised after the word "summarize" — for example:\n\n`Summarize: <your text here>`\n\nIn Demo mode this uses a local extractive summariser (no network). Connect a Kimi API key for abstractive summaries that capture nuance.';
    }
    return summary;
  }

  if (/\b(poem|poetry|haiku|verse|shayari|song lyrics)\b/i.test(lower)) return poemReply(text);
  if (/\b(joke|funny|make me laugh|chutkula)\b/i.test(lower)) return jokeReply();
  if (/\b(ideas?|brainstorm|suggestions?|name ideas)\b/i.test(lower) && /\b(for|about|on|give|suggest|brainstorm)\b/i.test(lower)) {
    return ideasReply(text);
  }

  // Code requests
  const lang = detectLanguage(lower);
  const wantsCode =
    /\b(write|create|build|make|generate|implement|code|script|function|program|snippet|example|show me|starter|template|how\s+(to|do|can|should))\b/i.test(
      lower,
    );
  if (lang && wantsCode) {
    const reply = codeReply(text, lang);
    if (reply) return reply;
  }
  if (!lang && wantsCode && /\b(code|script|function|program|snippet|component|class|algorithm)\b/i.test(lower)) {
    return [
      'I can share starter code in Demo mode, but I need to know the language. Try one of these:',
      '',
      '- `Write a Python script to rename files in a folder`',
      '- `Write a JavaScript function to debounce another function`',
      '- `Create a React counter component`',
      '- `Show me a SQL query with a LEFT JOIN`',
      '- `How to center a div with CSS`',
      '',
      'Or open **Settings** and connect a Kimi API key — then I can generate code for any task in any language.',
    ].join('\n');
  }

  // Knowledge notes
  if (/\b(explain|what is|what are|what's|how (does|do|is)|why|define|definition|meaning|difference between|tell me about|kya hai|kya hota|samjhao)\b/i.test(lower) || KNOWLEDGE.some((k) => k.test.test(lower))) {
    const hit = KNOWLEDGE.find((k) => k.test.test(lower));
    if (hit) return hit.body;
  }

  // Honest fallback
  const topic = text.length > 90 ? `${text.slice(0, 87).trim()}…` : text;
  return [
    '### I can\'t answer that one in Demo mode',
    '',
    `You asked: **"${topic}"**`,
    '',
    "I'm currently running without a language model, so I only have built-in templates for greetings, arithmetic, summaries, common tech topics, starter code and small creative prompts. I don't want to invent an answer I can't back up.",
    '',
    '### To get a real answer',
    '',
    '1. Click **Settings** (bottom of the sidebar).',
    '2. Pick **Kimi API (OpenAI-compatible)**.',
    '3. Paste your Moonshot API key, choose a model and a Base URL:',
    '   - `https://api.moonshot.ai/v1` — international',
    '   - `https://api.moonshot.cn/v1` — China',
    '   - or any OpenAI-compatible endpoint such as `https://api.openai.com/v1`',
    '4. Save and send your question again.',
    '',
    'Or try one of the things I *can* do offline: `what is 15% of 240`, `Explain how DNS works`, `Write a Python script to rename files`, `Summarize: …`, `What can you do?`',
  ].join('\n');
}

export function isGreeting(text) {
  return GREETING_RE.test(String(text || '').trim().toLowerCase());
}
