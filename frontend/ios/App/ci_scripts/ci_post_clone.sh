#!/usr/bin/env bash
# Xcode Cloud - build the Capacitor web bundle before Archive.
# Runs on Apple's Macs so you can ship iOS updates from Windows.
set -euo pipefail

echo "=== ci_post_clone: Student Padel Ireland (Capacitor) ==="

cd "${CI_PRIMARY_REPOSITORY_PATH}/frontend"

# Say which command broke, so the Xcode Cloud log is easy to read.
trap 'code=$?; echo "error: ci_post_clone failed at line ${LINENO} (exit ${code}): ${BASH_COMMAND}" >&2' ERR

# Capacitor 8 needs Node 22+. Use the official self-contained build from nodejs.org.
# Homebrew's node links to separate Homebrew libraries, and aborts (exit 134) when
# the versions on the build machine do not match.
# To upgrade: change the version and copy both checksums from
# https://nodejs.org/dist/v<version>/SHASUMS256.txt
NODE_VERSION="22.24.0"
case "$(uname -m)" in
  arm64)
    NODE_ARCH="arm64"
    NODE_SHA256="3c50870c74752340f1413be9b5005f1b1d71dbbe8e1a890a9425568614a75b5b"
    ;;
  x86_64)
    NODE_ARCH="x64"
    NODE_SHA256="c31d8e8e0312aa534472f9bbc08745cc00df11ec32038a29a52c34a486478741"
    ;;
  *)
    echo "error: unsupported architecture $(uname -m)" >&2
    exit 1
    ;;
esac

NODE_NAME="node-v${NODE_VERSION}-darwin-${NODE_ARCH}"
NODE_DIR="$(mktemp -d)"
echo "Installing ${NODE_NAME} from nodejs.org…"
curl -fsSL --retry 5 --retry-delay 3 --connect-timeout 30 \
  -o "${NODE_DIR}/node.tar.gz" \
  "https://nodejs.org/dist/v${NODE_VERSION}/${NODE_NAME}.tar.gz"
echo "${NODE_SHA256}  ${NODE_DIR}/node.tar.gz" | shasum -a 256 -c -
tar -xzf "${NODE_DIR}/node.tar.gz" -C "${NODE_DIR}"
export PATH="${NODE_DIR}/${NODE_NAME}/bin:${PATH}"

echo "node $(node -v) / npm $(npm -v)"

# Prefer Xcode Cloud workflow env vars; fall back to production defaults.
export VITE_API_URL="${VITE_API_URL:-https://student-padel-ireland.onrender.com}"
export VITE_WEB_ORIGIN="${VITE_WEB_ORIGIN:-https://studentpadel.ie}"

echo "VITE_API_URL=${VITE_API_URL}"
echo "VITE_WEB_ORIGIN=${VITE_WEB_ORIGIN}"

# Xcode Cloud npm can flake under high concurrency
npm config set maxsockets 3
npm ci
npm run build:native

echo "=== ci_post_clone complete ==="
