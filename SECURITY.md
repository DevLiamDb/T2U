# Security Policy

**T2U** is designed to run **100% locally and offline** — zero telemetry, zero cloud uploads, zero API keys, and no request to the internet unless you ask for it with `--allow-network`.

## Supported Versions

| Version | Supported |
|---|---|
| `2.0.x` | ✅ Yes |
| `1.0.x` | ❌ No, update to 2.0 |

---

## Reporting a Vulnerability (No Email Required)

**Please do not report security vulnerabilities in public GitHub Issues, Discussions, or Pull Requests.**

Instead, please use GitHub's built-in **Private Vulnerability Reporting** channel:

1. Go to the **Security** tab of this repository.
2. Click **Advisories** in the left sidebar.
3. Click **Report a vulnerability** to open a private, confidential advisory form.

### What to include in your report
- **Affected component** (CLI / extractor / static server / shader compiler / Unity C# importer).
- **Steps to reproduce** or a minimal proof of concept.
- **Expected impact** (e.g. path traversal, arbitrary file write, shader/ShaderLab injection, XSS in generated reports).

### What you can expect
- Private acknowledgement via the GitHub Security Advisory thread.
- Investigation and a fix in a private advisory branch before public disclosure.
- Credit in the release notes (if you wish to be credited).

---

## Built-in Security Boundaries

- **Offline by default**: T2U never phones home and resolves Draco/Basis decoders from local `node_modules`. The exported page cannot reach the internet or your local network, WebRTC included; only its own address and T2U's server answer.
- **Browser sandbox**: the page runs inside the browser's own sandbox. On Linux systems where it cannot start, T2U says so and goes on without it.
- **`--build`** is the exception: it runs the project's own build commands on your computer, outside the browser. Nothing else runs them.
- **Path confinement**: The exporter, its local server and the Unity `T2UMapImporter` stay inside their folder and check symbolic links. The exporter and the importer also refuse unknown extensions and Windows reserved names; the server refuses dot files such as `.env`.
- **Nothing is overwritten by surprise**: the export stops when the output folder holds something else than an earlier export of the same page (`--force` skips this), and a map made from another page is imported beside the first one.
- **Imported bundles**: only files named in the manifest are copied, shaders may include URP files only, and a `.glb` that points to other files is refused.
- **Shader compiler sanitization**: Rejects oversized shader inputs, removes every `#include` of the page, strips injection payloads outside valid HLSL blocks, and avoids prototype pollution.
- **Safe report generation**: Generated HTML reports escape untrusted strings and have a Content-Security-Policy without network access. Their own inline script is allowed.
