#!/bin/sh
# Orbit Swarm POSIX installer — zero sudo, zero shell profile edits, single user-owned folder (~/.orbit-swarm).
set -eu

DEFAULT_FROM="https://github.com/Orbit-Labs-AI/Orbit-Swarm/releases/latest/download"
SWARM_HOME="${SWARM_HOME:-$HOME/.orbit-swarm}"
SWARM_FROM="${SWARM_FROM:-$DEFAULT_FROM}"
SWARM_CHANNEL="${SWARM_CHANNEL:-stable}"
RELEASE_KEY="xU70+U6UJscZRg36TxcL9QU80j4qtyRz9UiLJtjFxwM="
SWARM_PUBKEY="${SWARM_PUBKEY:-$RELEASE_KEY}"
SWARM_VERSION=""
BIN_DIR="${SWARM_BIN_DIR:-$HOME/.local/bin}"
LINK_BIN=1

SWARM_LOCALE="${SWARM_LANG:-${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}}"
SWARM_ZH=0
case "$SWARM_LOCALE" in
  zh|zh[._-]*|ZH|ZH[._-]*) SWARM_ZH=1 ;;
esac

say() {
  if [ "$SWARM_ZH" -eq 1 ]; then printf '%s\n' "$2"; else printf '%s\n' "$1"; fi
}

usage() {
  if [ "$SWARM_ZH" -eq 1 ]; then
    cat <<'EOF'
用法：install.sh [--from 发布地址或本地目录] [--version 版本号] [--channel stable|beta] [--home 安装目录] [--bin-dir 链接目录] [--pubkey 公钥] [--no-link]
EOF
  else
    cat <<'EOF'
Usage: install.sh [--from URL_OR_DIR] [--version VER] [--channel stable|beta] [--home DIR] [--bin-dir DIR] [--pubkey B64] [--no-link]
EOF
  fi
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --from) SWARM_FROM="$2"; shift 2 ;;
    --version) SWARM_VERSION="$2"; shift 2 ;;
    --channel) SWARM_CHANNEL="$2"; shift 2 ;;
    --home) SWARM_HOME="$2"; shift 2 ;;
    --bin-dir) BIN_DIR="$2"; shift 2 ;;
    --pubkey) SWARM_PUBKEY="$2"; shift 2 ;;
    --no-link) LINK_BIN=0; shift ;;
    -h|--help) usage; exit 0 ;;
    *) say "unknown option: $1" "未知选项：$1" >&2; usage >&2; exit 2 ;;
  esac
done

fail() {
  if [ "$SWARM_ZH" -eq 1 ] && [ "$#" -ge 2 ]; then
    echo "orbit-swarm 安装：$2" >&2
  else
    echo "orbit-swarm install: $1" >&2
  fi
  exit 1
}

case "$(uname -m)" in
  arm64|aarch64) ARCH=arm64 ;;
  x86_64|amd64) ARCH=x64 ;;
  *) fail "unsupported architecture: $(uname -m)" "不支持的处理器架构：$(uname -m)" ;;
esac
case "$(uname -s)" in
  Darwin)
    OS=darwin
    MAC_VER=$(sw_vers -productVersion)
    [ "${MAC_VER%%.*}" -ge 13 ] || fail "macOS $MAC_VER is older than the minimum supported macOS 13 for Node 26" "macOS $MAC_VER 低于 Node 26 要求的最低版本 macOS 13"
    if [ "$ARCH" = x64 ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ]; then
      say "orbit-swarm install: running under Rosetta on Apple Silicon; selecting darwin-arm64" "orbit-swarm 安装：检测到 Apple Silicon 上的 Rosetta，改用 darwin-arm64" >&2
      ARCH=arm64
    fi ;;
  Linux)
    OS=linux
    LDD_OUT="$(ldd --version 2>&1 || true)"
    case "$LDD_OUT" in *musl*|*Alpine*) fail "musl/Alpine Linux is not supported (requires glibc >= 2.28)" "不支持 musl/Alpine Linux（需要 glibc >= 2.28）" ;; esac
    GLIBC_VER="$(printf '%s\n' "$LDD_OUT" | head -n 1 | grep -oE '[0-9]+\.[0-9]+' | tail -n 1)"
    if [ -n "$GLIBC_VER" ]; then
      major=${GLIBC_VER%.*}
      if [ "$major" -lt 2 ] || { [ "$major" -eq 2 ] && [ "${GLIBC_VER#*.}" -lt 28 ]; }; then
        fail "Linux glibc $GLIBC_VER is older than the minimum required glibc 2.28" "Linux glibc $GLIBC_VER 低于要求的最低版本 glibc 2.28"
      fi
    fi ;;
  *) fail "unsupported operating system: $(uname -s) (supported: macOS, Linux; on Windows use WSL2)" "不支持的操作系统：$(uname -s)（支持 macOS、Linux；Windows 请在 WSL2 中使用）" ;;
esac
TARGET="$OS-$ARCH"
for dir in "$SWARM_HOME" "$SWARM_HOME/state" "$SWARM_HOME/versions"; do
  [ ! -L "$dir" ] || fail "destination $dir is a symbolic link" "目标目录 $dir 不能是符号链接"
  [ ! -e "$dir" ] || [ -O "$dir" ] || fail "destination $dir is not owned by the current user" "目标目录 $dir 不属于当前用户"
done

printf '%s\n' "$SWARM_PUBKEY" | grep -Eq '^[A-Za-z0-9+/]{43}=$' && [ "${#SWARM_PUBKEY}" -eq 44 ] &&
  [ "$SWARM_PUBKEY" != "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" ] || fail "use a signed installer or supply a pinned Ed25519 key with --pubkey" "请使用带签名的安装脚本，或通过 --pubkey 提供固定的 Ed25519 公钥"
PRIOR="$SWARM_HOME/state/install.json"
[ ! -L "$PRIOR" ] || fail "install.json must not be a symbolic link" "install.json 不能是符号链接"
case "$SWARM_FROM" in
  https://*) LOCAL_SOURCE=0 ;;
  *://*) fail "use an HTTPS or local release source" "请使用 HTTPS 地址或本地发布目录" ;;
  *)
    [ -d "$SWARM_FROM" ] || fail "local release source directory does not exist: $SWARM_FROM" "本地发布目录不存在：$SWARM_FROM"
    LOCAL_SOURCE=1 ;;
esac

sha256_of() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$1" | awk '{print $NF}'
  else
    fail "no SHA-256 tool found (need shasum, sha256sum, or openssl)" "找不到 SHA-256 校验工具（需要 shasum、sha256sum 或 openssl）"
  fi
}

fetch_file() {
  src="$1"; dst="$2"
  if [ "$LOCAL_SOURCE" -eq 1 ]; then
    [ -f "$SWARM_FROM/$src" ] || fail "missing file in local source: $src" "本地发布目录缺少文件：$src"
    cp "$SWARM_FROM/$src" "$dst"
  else
    command -v curl >/dev/null 2>&1 || fail "curl is required for online installation" "在线安装需要 curl"
    curl -fsSL --proto '=https' --proto-redir '=https' --max-time 180 "$SWARM_FROM/$src" -o "$dst" || fail "failed to download $src" "下载失败：$src"
  fi
}

has_python3() {
  command -v python3 >/dev/null 2>&1 || return 1
  if [ "$OS" = darwin ] && [ "$(command -v python3)" = "/usr/bin/python3" ]; then
    xcode-select -p >/dev/null 2>&1 || return 1
  fi
  return 0
}

verify_ed25519_sig() {
  data_file="$1"; sig_file="$2"; pub_b64="$3"
  if [ -n "${SWARM_VERIFIER:-}" ]; then
    "$SWARM_VERIFIER" "$data_file" "$sig_file" "$pub_b64" || fail "Ed25519 signature check failed for $(basename "$data_file")"
    return 0
  fi
  if command -v node >/dev/null 2>&1; then
    node -e '
      const crypto = require("node:crypto"), fs = require("node:fs");
      const [dataPath, sigPath, pubB64] = process.argv.slice(1);
      const raw = Buffer.from(pubB64, "base64");
      if (raw.length !== 32) process.exit(2);
      const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), raw]);
      const ok = crypto.verify(null, fs.readFileSync(dataPath), crypto.createPublicKey({ key: spki, format: "der", type: "spki" }), fs.readFileSync(sigPath));
      process.exit(ok ? 0 : 1);
    ' "$data_file" "$sig_file" "$pub_b64" || fail "Ed25519 signature check failed for $(basename "$data_file")"
    return 0
  fi
  if command -v openssl >/dev/null 2>&1 && openssl pkeyutl -help 2>&1 | grep -q -- '-rawin'; then
    printf '%s' "$pub_b64" | grep -Eq '^[A-Za-z0-9+/]{43}=$' || fail "invalid Ed25519 public key"
    PEM_FILE="$WORK/verify-pub.pem"
    printf -- '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA%s\n-----END PUBLIC KEY-----\n' "$pub_b64" > "$PEM_FILE"
    if openssl pkeyutl -verify -pubin -inkey "$PEM_FILE" -rawin -in "$data_file" -sigfile "$sig_file" >/dev/null 2>&1; then
      rm -f "$PEM_FILE"
      return 0
    fi
    rm -f "$PEM_FILE"
    fail "Ed25519 signature check failed for $(basename "$data_file")"
  fi
  if command -v perl >/dev/null 2>&1 && perl -MDigest::SHA -MMIME::Base64 -MMath::BigInt -e 1 >/dev/null 2>&1; then
    perl -e '
      use strict; use warnings;
      use Digest::SHA;
      use MIME::Base64 qw(decode_base64);
      use Math::BigInt;
      my ($data_path, $sig_path, $pub_b64) = @ARGV;
      exit 2 unless defined $pub_b64 && $pub_b64 =~ m{\A[A-Za-z0-9+/]{43}=\z};
      my $A_bytes = decode_base64($pub_b64);
      exit 2 unless length($A_bytes) == 32 && $A_bytes ne (chr(0) x 32);
      open my $sfh, "<:raw", $sig_path or exit 1;
      my $sig = do { local $/; <$sfh> };
      close $sfh;
      exit 1 unless defined $sig && length($sig) == 64;
      my ($R_bytes, $S_bytes) = (substr($sig, 0, 32), substr($sig, 32, 32));
      my $p = Math::BigInt->new(2)->bpow(255)->bsub(19);
      my $L = Math::BigInt->new(2)->bpow(252)->badd("27742317777372353535851937790883648493");
      my $d = Math::BigInt->new("-121665")->bmul(Math::BigInt->new("121666")->bmodinv($p))->bmod($p);
      my $d2 = Math::BigInt->new(2)->bmul($d)->bmod($p);
      my $I = Math::BigInt->new(2)->bmodpow(($p - 1) / 4, $p);
      my $Bx = Math::BigInt->new("15112221349535400772501151409588531511454012693041857206046113283949847762202");
      my $By = Math::BigInt->new("46316835694926478169428394003475163141307993866256225615783033603165251855960");
      sub le_int { Math::BigInt->from_hex("0x" . unpack("H*", scalar reverse($_[0]))) }
      sub modp { my $x = $_[0]->copy()->bmod($p); $x->badd($p) if $x->is_neg; $x }
      my $S = le_int($S_bytes);
      exit 1 unless $S->bcmp($L) < 0;
      sub decode_pt {
        my @b = unpack("C32", $_[0]);
        my $sign = ($b[31] >> 7) & 1;
        $b[31] &= 0x7f;
        my $y = le_int(pack("C32", @b));
        exit 1 unless $y->bcmp($p) < 0;
        my $y2 = modp($y * $y);
        my $u = modp($y2 - 1);
        my $v = modp($d * $y2 + 1);
        my $v3 = modp($v * $v * $v);
        my $v7 = modp($v3 * $v3 * $v);
        my $x = modp(modp($u * $v3) * modp($u * $v7)->bmodpow(($p - 5) / 8, $p));
        my $vx2 = modp($v * $x * $x);
        if ($vx2 != $u) {
          if ($vx2 == modp(-$u)) { $x = modp($x * $I); }
          else { exit 1; }
        }
        exit 1 if $x->is_zero && $sign;
        $x = modp($p - $x) if ($x->is_odd ? 1 : 0) != $sign;
        return [$x, $y, Math::BigInt->bone(), modp($x * $y)];
      }
      sub pt_add {
        my ($P, $Q) = @_;
        my $A = modp(($P->[1] - $P->[0]) * ($Q->[1] - $Q->[0]));
        my $B = modp(($P->[1] + $P->[0]) * ($Q->[1] + $Q->[0]));
        my $C = modp($d2 * $P->[3] * $Q->[3]);
        my $D = modp(2 * $P->[2] * $Q->[2]);
        my ($E, $F, $G, $H) = (modp($B - $A), modp($D - $C), modp($D + $C), modp($B + $A));
        return [modp($E * $F), modp($G * $H), modp($F * $G), modp($E * $H)];
      }
      my ($A, $R) = (decode_pt($A_bytes), decode_pt($R_bytes));
      open my $dfh, "<:raw", $data_path or exit 1;
      my $sha = Digest::SHA->new(512);
      $sha->add($R_bytes, $A_bytes);
      $sha->addfile($dfh);
      close $dfh;
      my $k = le_int($sha->digest())->bmod($L);
      my $B = [$Bx, $By, Math::BigInt->bone(), modp($Bx * $By)];
      my $negA = [modp(-$A->[0]), $A->[1], Math::BigInt->bone(), modp(-$A->[3])];
      my $BA = pt_add($B, $negA);
      my $sb = substr($S->as_bin(), 2); $sb = ("0" x (253 - length($sb))) . $sb;
      my $kb = substr($k->as_bin(), 2); $kb = ("0" x (253 - length($kb))) . $kb;
      my $Q = [Math::BigInt->bzero(), Math::BigInt->bone(), Math::BigInt->bone(), Math::BigInt->bzero()];
      my $started = 0;
      for my $i (0 .. 252) {
        $Q = pt_add($Q, $Q) if $started;
        my ($bs, $bk) = (substr($sb, $i, 1), substr($kb, $i, 1));
        if ($bs && $bk) { $Q = pt_add($Q, $BA); $started = 1; }
        elsif ($bs) { $Q = pt_add($Q, $B); $started = 1; }
        elsif ($bk) { $Q = pt_add($Q, $negA); $started = 1; }
      }
      my $ok = !$Q->[2]->is_zero && !$R->[2]->is_zero &&
        modp($Q->[0] * $R->[2]) == modp($R->[0] * $Q->[2]) &&
        modp($Q->[1] * $R->[2]) == modp($R->[1] * $Q->[2]);
      exit($ok ? 0 : 1);
    ' "$data_file" "$sig_file" "$pub_b64" || fail "Ed25519 signature check failed for $(basename "$data_file")"
    return 0
  fi
  if has_python3; then
    python3 -c '
import base64, hashlib, sys
data_path, sig_path, pub_b64 = sys.argv[1:4]
A_bytes = base64.b64decode(pub_b64, validate=True)
if len(A_bytes) != 32 or A_bytes == b"\x00" * 32: sys.exit(2)
sig = open(sig_path, "rb").read()
if len(sig) != 64: sys.exit(1)
R_bytes, S_bytes = sig[:32], sig[32:]
p = (1 << 255) - 19
L = (1 << 252) + 27742317777372353535851937790883648493
d = (-121665 * pow(121666, -1, p)) % p
I = pow(2, (p - 1) // 4, p)
Bx = 15112221349535400772501151409588531511454012693041857206046113283949847762202
By = 46316835694926478169428394003475163141307993866256225615783033603165251855960
S = int.from_bytes(S_bytes, "little")
if S >= L: sys.exit(1)
def decode_pt(b):
    y = int.from_bytes(b, "little")
    sign = y >> 255
    y &= (1 << 255) - 1
    if y >= p: sys.exit(1)
    y2 = (y * y) % p
    u = (y2 - 1) % p
    v = (d * y2 + 1) % p
    v3 = (v * v * v) % p
    v7 = (v3 * v3 * v) % p
    x = (u * v3 * pow((u * v7) % p, (p - 5) // 8, p)) % p
    vx2 = (v * x * x) % p
    if vx2 != u:
        if vx2 == (-u) % p: x = (x * I) % p
        else: sys.exit(1)
    if x == 0 and sign: sys.exit(1)
    if (x & 1) != sign: x = p - x
    return (x, y, 1, (x * y) % p)
def add(P, Q):
    A = ((P[1] - P[0]) * (Q[1] - Q[0])) % p
    B = ((P[1] + P[0]) * (Q[1] + Q[0])) % p
    C = (2 * d * P[3] * Q[3]) % p
    D = (2 * P[2] * Q[2]) % p
    E, F, G, H = (B - A) % p, (D - C) % p, (D + C) % p, (B + A) % p
    return ((E * F) % p, (G * H) % p, (F * G) % p, (E * H) % p)
def mul(P, s):
    Q = (0, 1, 1, 0)
    while s > 0:
        if s & 1: Q = add(Q, P)
        P = add(P, P)
        s >>= 1
    return Q
A, R = decode_pt(A_bytes), decode_pt(R_bytes)
h = hashlib.sha512()
h.update(R_bytes); h.update(A_bytes)
with open(data_path, "rb") as f:
    for chunk in iter(lambda: f.read(65536), b""): h.update(chunk)
k = int.from_bytes(h.digest(), "little") % L
lhs = mul((Bx, By, 1, (Bx * By) % p), S)
rhs = add(R, mul(A, k))
ok = lhs[2] != 0 and rhs[2] != 0 and (lhs[0] * rhs[2] - rhs[0] * lhs[2]) % p == 0 and (lhs[1] * rhs[2] - rhs[1] * lhs[2]) % p == 0
sys.exit(0 if ok else 1)
' "$data_file" "$sig_file" "$pub_b64" || fail "Ed25519 signature check failed for $(basename "$data_file")"
    return 0
  fi
  fail "pinned/offline install requires an existing trusted verifier (node, OpenSSL 3+, perl, python3, or SWARM_VERIFIER) before unpacking"
}

has_xz() {
  [ "${SWARM_NO_XZ:-0}" = "1" ] && return 1
  command -v xz >/dev/null 2>&1 || return 1
  printf 'ok' | xz -c 2>/dev/null | xz -dc >/dev/null 2>&1 || return 1
  return 0
}

# No candidate program runs until a pre-existing verifier has checked pinned or offline bytes.
umask 077
mkdir -p "$SWARM_HOME/versions" "$SWARM_HOME/state"
chmod 700 "$SWARM_HOME" "$SWARM_HOME/state"
chmod 755 "$SWARM_HOME/versions"
WORK="$(mktemp -d "$SWARM_HOME/versions/.new-XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
trap 'exit 1' INT TERM HUP

fetch_file "releases.json" "$WORK/releases.json"
fetch_file "releases.json.sig" "$WORK/releases.json.sig"
fetch_file "SHA256SUMS" "$WORK/SHA256SUMS"
verify_ed25519_sig "$WORK/releases.json" "$WORK/releases.json.sig" "$SWARM_PUBKEY"
INDEX_SHA="$(sha256_of "$WORK/releases.json")"

parse_index() {
  if command -v node >/dev/null 2>&1; then
    node -e '
      const fs = require("node:fs");
      const idx = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const channel = process.argv[2], reqVer = process.argv[3], target = process.argv[4], pref = process.argv[5];
      const ver = reqVer || (idx.channels && idx.channels[channel]);
      if (!ver || !idx.releases || !idx.releases[ver]) { console.error("release not found: " + (ver || channel)); process.exit(1); }
const [pin, state, digest] = process.argv.slice(6);
const prior = fs.existsSync(state) ? JSON.parse(fs.readFileSync(state)) : null;
if (idx.form !== 1 || !Number.isSafeInteger(idx.key_epoch) || idx.key_epoch < 1) throw Error("invalid release index");
if (prior && !prior.trusted_keys?.some(k => !k.placeholder && k.epoch === idx.key_epoch && k.pubkey_b64 === pin &&
    (k.valid_from == null || Date.parse(k.valid_from) <= Date.now()))) throw Error("not a trusted key for this installation");
function below(ver, floor) {
  const fields = value => {
    const parts = /^(\d+)\.(\d+)\.(\d+)(?:-([\w.-]+))?$/.exec(value);
    if (!parts) throw Error("invalid version " + value);
    return [...parts.slice(1, 4).map(Number), ...(parts[4] ? parts[4].split(".") : [])];
  };
  const a = fields(ver), b = fields(floor);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === b[i]) continue;
    if (a[i] == null || b[i] == null) return i === 3 ? b[i] == null : a[i] == null;
    const an = /^\d+$/.test(a[i]), bn = /^\d+$/.test(b[i]);
    if (an !== bn) return an;
    return an ? Number(a[i]) < Number(b[i]) : a[i] < b[i];
  }
  return false;
}
const at = Date.parse(idx.published_at), priorAt = prior ? Date.parse(prior.published_at) : NaN;
if (!Number.isFinite(at)) throw Error("invalid published_at in releases.json");
if (below(ver, idx.min_version) || prior?.min_version && below(ver, prior.min_version)) throw Error("version below minimum permitted release");
if (prior && (idx.key_epoch < prior.key_epoch || prior.min_version && below(idx.min_version, prior.min_version) ||
    Number.isFinite(priorAt) && (at < priorAt || at === priorAt && prior.index_sha256 && digest !== prior.index_sha256))) {
  throw Error("release index is older than or conflicts with the installed index; use swarm update");
}
if (prior?.yanked?.some(y => y.version === ver)) throw Error("version is withdrawn; use swarm update");
      const yanked = (idx.yanked || []).find(y => y.version === ver);
      if (yanked) { console.error("version " + ver + " is withdrawn: " + yanked.why); process.exit(1); }
      const t = idx.releases[ver].targets && idx.releases[ver].targets[target];
      if (!t) { console.error("no build for target " + target); process.exit(1); }
      const fmt = (pref === "xz" && t.xz) ? "xz" : (t.gz ? "gz" : "xz");
      const a = t[fmt];
      if (!a) { console.error("no archive for target " + target); process.exit(1); }
      console.log([ver, fmt, a.file, a.bytes, a.sha256, idx.key_epoch].join("\t"));
    ' "$WORK/releases.json" "$SWARM_CHANNEL" "$SWARM_VERSION" "$TARGET" "$1" "$SWARM_PUBKEY" "$PRIOR" "$INDEX_SHA"
  elif command -v perl >/dev/null 2>&1 && perl -MJSON::PP -MTime::Local -e 1 >/dev/null 2>&1; then
    perl -e '
      use strict; use warnings;
      use JSON::PP qw(decode_json);
      use Time::Local qw(timegm);
      my ($file, $channel, $req_ver, $target, $pref, $pin, $state, $digest) = @ARGV;
      my $slurp = sub { open my $fh, "<:raw", $_[0] or die "cannot read $_[0]\n"; local $/; my $d = <$fh>; close $fh; $d };
      my $idx = decode_json($slurp->($file));
      my $ver = ($req_ver ne "") ? $req_ver : ($idx->{channels} && $idx->{channels}{$channel});
      die "release not found: " . ($ver // $channel) . "\n" unless defined $ver && $idx->{releases} && exists $idx->{releases}{$ver};
      my $epoch = $idx->{key_epoch};
      die "invalid release index\n" unless defined $idx->{form} && $idx->{form} == 1 && defined $epoch && !ref($epoch) && $epoch =~ /\A[1-9]\d*\z/;
      sub instant {
        my ($s) = @_;
        die "invalid published_at in releases.json\n" unless defined $s && $s =~ /\A(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|([+-])(\d{2}):?(\d{2}))\z/;
        my ($Y,$M,$D,$h,$m,$sec,$frac,$tz,$sgn,$th,$tm) = ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11);
        my $t = timegm($sec, $m, $h, $D, $M - 1, $Y - 1900);
        $t += ("0.$frac") + 0 if defined $frac;
        if ($tz ne "Z") { my $off = $th * 3600 + $tm * 60; $t += ($sgn eq "+") ? -$off : $off; }
        return $t;
      }
      sub semver {
        my ($v) = @_;
        die "invalid version " . ($v // "") . "\n" unless defined $v && $v =~ /\A(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?\z/;
        return [int($1), int($2), int($3), defined($4) ? [split /\./, $4] : undef];
      }
      sub below {
        my ($a, $b) = (semver($_[0]), semver($_[1]));
        for my $i (0..2) { return $a->[$i] < $b->[$i] if $a->[$i] != $b->[$i]; }
        my ($ap, $bp) = ($a->[3], $b->[3]);
        return 0 if !defined($ap) && !defined($bp);
        return 1 if defined($ap) && !defined($bp);
        return 0 if !defined($ap) && defined($bp);
        my $n = @$ap < @$bp ? @$ap : @$bp;
        for my $i (0..$n-1) {
          next if $ap->[$i] eq $bp->[$i];
          my ($an, $bn) = ($ap->[$i] =~ /\A\d+\z/, $bp->[$i] =~ /\A\d+\z/);
          return $an ? 1 : 0 if $an != $bn;
          return $an ? ($ap->[$i] < $bp->[$i]) : ($ap->[$i] lt $bp->[$i]);
        }
        return @$ap < @$bp;
      }
      my $at = instant($idx->{published_at});
      my $prior = (-e $state) ? decode_json($slurp->($state)) : undef;
      if ($prior) {
        my $now = time();
        my $trusted = grep { !$_->{placeholder} && defined $_->{epoch} && $_->{epoch} == $epoch && ($_->{pubkey_b64} // "") eq $pin &&
          (!defined $_->{valid_from} || instant($_->{valid_from}) <= $now) } @{$prior->{trusted_keys} || []};
        die "not a trusted key for this installation\n" unless $trusted;
      }
      die "version below minimum permitted release\n" if below($ver, $idx->{min_version}) || ($prior && $prior->{min_version} && below($ver, $prior->{min_version}));
      if ($prior) {
        my $old = instant($prior->{published_at});
        if ($epoch < $prior->{key_epoch} || ($prior->{min_version} && below($idx->{min_version}, $prior->{min_version})) ||
            $at < $old || ($at == $old && $prior->{index_sha256} && $prior->{index_sha256} ne $digest)) {
          die "release index is older than or conflicts with the installed index; use swarm update\n";
        }
        if (grep { ($_->{version} // "") eq $ver } @{$prior->{yanked} || []}) {
          die "version is withdrawn; use swarm update\n";
        }
      }
      for my $y (@{$idx->{yanked} || []}) {
        die "version $ver is withdrawn: " . ($y->{why} // "") . "\n" if ($y->{version} // "") eq $ver;
      }
      my $t = $idx->{releases}{$ver}{targets} && $idx->{releases}{$ver}{targets}{$target};
      die "no build for target $target\n" unless $t;
      my $fmt = ($pref eq "xz" && $t->{xz}) ? "xz" : ($t->{gz} ? "gz" : "xz");
      my $a = $t->{$fmt};
      die "no archive for target $target\n" unless $a;
      print join("\t", $ver, $fmt, $a->{file}, $a->{bytes}, $a->{sha256}, $epoch), "\n";
    ' "$WORK/releases.json" "$SWARM_CHANNEL" "$SWARM_VERSION" "$TARGET" "$1" "$SWARM_PUBKEY" "$PRIOR" "$INDEX_SHA"
  elif has_python3; then
    python3 -c '
import json, sys
idx = json.load(open(sys.argv[1]))
channel, req_ver, target, pref = sys.argv[2:6]
ver = req_ver or idx.get("channels", {}).get(channel)
if not ver or ver not in idx.get("releases", {}):
    sys.stderr.write("release not found\n"); sys.exit(1)
import datetime, os, re
pin, state, digest = sys.argv[6:]
def semver(v):
  m = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?", v)
  if not m: sys.exit("invalid release version")
  pre = [(0,int(x)) if x.isdigit() else (1,x) for x in (m[4] or "").split(".")]
  return tuple(map(int, m.groups()[:3])) + (m[4] is None, pre)
def instant(s):
  return datetime.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
epoch, published, floor = idx["key_epoch"], instant(idx["published_at"]), semver(idx["min_version"])
if idx["form"] != 1 or type(epoch) != int or epoch < 1: sys.exit("invalid release index")
if semver(ver) < floor: sys.exit("version below minimum permitted release")
if os.path.exists(state):
  prior = json.load(open(state))
  if not any(not k.get("placeholder") and k["epoch"] == epoch and k["pubkey_b64"] == pin and
             (k.get("valid_from") is None or instant(k["valid_from"]) <= datetime.datetime.now().timestamp()) for k in prior["trusted_keys"]):
    sys.exit("not a trusted key for this installation")
  if semver(ver) < semver(prior["min_version"]): sys.exit("version below minimum permitted release")
  old = instant(prior["published_at"])
  if epoch < prior["key_epoch"] or floor < semver(prior["min_version"]) or published < old or (published == old and prior.get("index_sha256",digest) != digest):
    sys.exit("release index is older than or conflicts with the installed index; use swarm update")
  if any(y["version"] == ver for y in prior.get("yanked", [])): sys.exit("version is withdrawn; use swarm update")
for y in idx.get("yanked", []):
    if y.get("version") == ver:
        sys.stderr.write("version " + ver + " is withdrawn: " + y.get("why","") + "\n"); sys.exit(1)
t = idx["releases"][ver].get("targets", {}).get(target)
if not t:
    sys.stderr.write("no build for target " + target + "\n"); sys.exit(1)
fmt = "xz" if (pref == "xz" and "xz" in t) else ("gz" if "gz" in t else "xz")
a = t[fmt]
print("\t".join([ver, fmt, a["file"], str(a["bytes"]), a["sha256"], str(epoch)]))
' "$WORK/releases.json" "$SWARM_CHANNEL" "$SWARM_VERSION" "$TARGET" "$1" "$SWARM_PUBKEY" "$PRIOR" "$INDEX_SHA"
  else
    fail "need node, perl, or python3 to parse releases.json"
  fi
}

PREF_FMT=gz
if has_xz; then PREF_FMT=xz; fi
META="$(parse_index "$PREF_FMT")" || exit 1
IFS="$(printf '\t')" read -r VER FMT ARCHIVE_FILE ARCHIVE_BYTES ARCHIVE_SHA EPOCH <<EOF
$META
EOF
case "$VER" in ""|.*|*[!a-zA-Z0-9.-]*) fail "invalid release version" ;; esac
case "$ARCHIVE_FILE" in ""|.*|*[!a-zA-Z0-9_.-]*) fail "invalid archive name" ;; esac
if [ -L "$SWARM_HOME/current" ]; then
  CUR_TARGET="$(readlink "$SWARM_HOME/current")"
  [ "$CUR_TARGET" = "versions/$VER" ] || fail "Orbit Swarm $(basename "$CUR_TARGET") is already installed; run 'swarm update' to change versions safely" "已安装 Orbit Swarm $(basename "$CUR_TARGET")；请运行 'swarm update' 安全切换版本"
elif [ -e "$SWARM_HOME/current" ]; then
  fail "current exists and is not an installed version link" "current 已存在但不是已安装版本的链接"
fi

fetch_file "$ARCHIVE_FILE" "$WORK/$ARCHIVE_FILE"
fetch_file "$ARCHIVE_FILE.sig" "$WORK/$ARCHIVE_FILE.sig"

ACTUAL_BYTES="$(wc -c < "$WORK/$ARCHIVE_FILE" | tr -d ' ')"
[ "$ACTUAL_BYTES" = "$ARCHIVE_BYTES" ] || fail "archive size mismatch for $ARCHIVE_FILE (got $ACTUAL_BYTES, expected $ARCHIVE_BYTES)" "压缩包 $ARCHIVE_FILE 大小不匹配（实际 $ACTUAL_BYTES，预期 $ARCHIVE_BYTES）"

ACTUAL_SHA="$(sha256_of "$WORK/$ARCHIVE_FILE")"
[ "$ACTUAL_SHA" = "$ARCHIVE_SHA" ] || fail "SHA-256 mismatch for $ARCHIVE_FILE" "文件 $ARCHIVE_FILE 的 SHA-256 校验失败"
grep -Fxq "$ACTUAL_SHA  $ARCHIVE_FILE" "$WORK/SHA256SUMS" || fail "missing or wrong SHA256SUMS entry for $ARCHIVE_FILE" "SHA256SUMS 中缺少 $ARCHIVE_FILE 或摘要不一致"

verify_ed25519_sig "$WORK/$ARCHIVE_FILE" "$WORK/$ARCHIVE_FILE.sig" "$SWARM_PUBKEY"

STAGE="$WORK/tree"
mkdir "$STAGE"
if [ "$FMT" = "xz" ]; then
  xz -dc "$WORK/$ARCHIVE_FILE" > "$WORK/archive.tar"
else
  gzip -dc "$WORK/$ARCHIVE_FILE" > "$WORK/archive.tar"
fi
export LC_ALL=C
tar -tvf "$WORK/archive.tar" > "$WORK/entries"
awk '!/^[-d]/ { exit 1 }' "$WORK/entries" || fail "MANIFEST cannot include links or special files"
tar -tf "$WORK/archive.tar" > "$WORK/paths"
awk '/^\/|\/\/|(^|\/)\.\.?($|\/)|[[:cntrl:]]/ || seen[$0]++ { exit 1 }' "$WORK/paths" || fail "invalid or duplicate archive path"
for part in MANIFEST MANIFEST.sig; do
  tar -xOf "$WORK/archive.tar" "$part" > "$WORK/$part" || fail "archive missing $part"
done
verify_ed25519_sig "$WORK/MANIFEST" "$WORK/MANIFEST.sig" "$SWARM_PUBKEY"
tar -xpf "$WORK/archive.tar" -C "$STAGE"
cmp "$STAGE/MANIFEST" "$WORK/MANIFEST" || fail "archive MANIFEST changed"
(
  cd "$STAGE"
  find . ! -type f ! -type d -print > "$WORK/special"
  [ ! -s "$WORK/special" ] || fail "MANIFEST cannot include links or special files"
  if [ "$OS" = darwin ]; then
    find . -type f -exec stat -f '%Lp %z %l %N' {} + > "$WORK/files"
  else
    find . -type f -exec stat -c '%a %s %h %n' {} + > "$WORK/files"
  fi
  awk -v version="$VER" -v target="$TARGET" -v epoch="$EPOCH" '
    NR==FNR {
      if (FNR==1) {
        if ($1!="orbit-swarm-manifest" || $2!="1" || $3!="version=" version || $4!="target=" target ||
            $5!="key_epoch=" epoch || $6!~/^built=.+$/ || NF!=6) exit 1
        next
      }
      file=substr($0, length($1 $2 $3)+4)
      if ($1!~/^0(644|755)$/ || $2!~/^[0-9]+$/ || length($3)!=64 || $3!~/^[a-f0-9]+$/ ||
          !file || file=="MANIFEST" || file=="MANIFEST.sig" || file~/[[:cntrl:]]/ ||
          file~/^\/|\/\/|(^|\/)\.\.?($|\/)/ || ("x" file)<=("x" prev)) exit 1
      prev=file
      wanted["./" file]=substr($1,2) " " $2
      print $3 "  " file
      next
    }
    {
      file=substr($0, length($1 $2 $3)+4)
      if ($3!=1) exit 1
      if (file=="./MANIFEST" || file=="./MANIFEST.sig") next
      if (!(file in wanted) || wanted[file]!=($1 " " $2)) exit 1
      delete wanted[file]
    }
    END { for (file in wanted) exit 1 }
  ' MANIFEST "$WORK/files" > "$WORK/sums" || fail "files, sizes or modes disagree with MANIFEST"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum -c "$WORK/sums" >/dev/null || fail "SHA-256 mismatch against MANIFEST"
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 -c "$WORK/sums" >/dev/null || fail "SHA-256 mismatch against MANIFEST"
  else
    while read -r sum file; do
      [ "$(sha256_of "./$file")" = "$sum" ] || fail "SHA-256 mismatch against MANIFEST"
    done < "$WORK/sums"
  fi
)
[ -x "$STAGE/bin/swarm" ] || fail "archive missing executable bin/swarm"

# Run the bundled Node from the verified archive, not the previous installation.
SWARM_ZH="$SWARM_ZH" "$STAGE/node/bin/node" - "$WORK" "$SWARM_HOME" "$VER" "$SWARM_CHANNEL" "$SWARM_FROM" "$SWARM_PUBKEY" "$LINK_BIN" "$BIN_DIR" <<'JS'
const fs = require("node:fs");
const { join } = require("node:path");
const { hash } = require("node:crypto");
const [work, home, version, channel, source, key, link, bin] = process.argv.slice(2);
const stage = join(work, "tree"), dest = join(home, "versions", version);
const file = join(home, "state/install.json");
const indexBytes = fs.readFileSync(join(work, "releases.json"));
const idx = JSON.parse(indexBytes), digest = hash("sha256", indexBytes);
const prior = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : null;
const withdrawn = new Map();
for (const item of [...(prior?.yanked ?? []), ...(idx.yanked ?? [])]) {
  if (!item?.version) continue;
  const prev = withdrawn.get(item.version);
  withdrawn.set(item.version, { version: item.version, why: item.why || prev?.why || "", stop: !!(item.stop || prev?.stop) });
}
const yanked = [...withdrawn.values()];
const stat = path => fs.lstatSync(path, { throwIfNoEntry: false });
function equal(left, right) {
  const a = stat(left), b = stat(right);
  if (!a || !b || Boolean(a.mode & 0o111) !== Boolean(b.mode & 0o111)) return false;
  if (a.isFile()) return b.isFile() && a.size === b.size && fs.readFileSync(left).equals(fs.readFileSync(right));
  if (!a.isDirectory() || !b.isDirectory()) return false;
  const names = fs.readdirSync(left);
  return names.length === fs.readdirSync(right).length && names.every(name => equal(join(left, name), join(right, name)));
}
fs.chmodSync(stage, 0o755);
if (!stat(dest)) fs.renameSync(stage, dest);
else if (!equal(stage, dest)) throw Error("existing " + dest + " differs from verified MANIFEST");

const current = join(home, "current");
const temp = join(work, "current");
fs.symlinkSync("versions/" + version, temp);
fs.renameSync(temp, current);
let binLink = prior?.bin_link ?? null;
if (link === "1") {
  fs.mkdirSync(bin, { recursive: true });
  const name = join(bin, "swarm"), target = join(current, "bin/swarm");
  if (!stat(name)) fs.symlinkSync(target, name);
  if (stat(name).isSymbolicLink() && fs.readlinkSync(name) === target) binLink = name;
  else console.error(process.env.SWARM_ZH === "1"
    ? "orbit-swarm 安装：保留已有的 " + name + "；请直接运行 " + target
    : "orbit-swarm install: keeping existing " + name + "; run directly via " + target);
}
let from = source;
if (source.startsWith("https://")) {
  const url = new URL(source);
  from = url.origin + url.pathname;
}
const keys = [...(prior?.trusted_keys ?? [])];
if (key && !keys.some(k => k.epoch === idx.key_epoch && k.pubkey_b64 === key)) keys.push({ epoch: idx.key_epoch, pubkey_b64: key });
const nextKey = idx.next_key;
if (nextKey?.pubkey_b64 && Number.isInteger(nextKey.epoch) &&
    !keys.some(k => k.epoch === nextKey.epoch && k.pubkey_b64 === nextKey.pubkey_b64)) {
  keys.push({ epoch: nextKey.epoch, pubkey_b64: nextKey.pubkey_b64, valid_from: nextKey.valid_from ?? null });
}
const state = {
  ...(prior ?? {
    form: 1, installed_at: new Date().toISOString(), method: "install.sh", channel, from,
    pi_version: null, completions: [], roots: []
  }),
  bin_link: binLink,
  trusted_keys: keys,
  key_epoch: Math.max(prior?.key_epoch ?? 0, idx.key_epoch),
  published_at: idx.published_at,
  index_sha256: digest,
  min_version: idx.min_version,
  yanked
};
const next = join(work, "install.json");
fs.writeFileSync(next, JSON.stringify(state, null, 2) + "\n", { mode: 0o600, flush: true });
fs.renameSync(next, file);
JS

say "Orbit Swarm $VER installed ($FMT, SHA-256 verified)" "已安装 Orbit Swarm $VER（$FMT，SHA-256 已校验）"
say "Path: $SWARM_HOME/current/bin/swarm" "路径：$SWARM_HOME/current/bin/swarm"
case ":${PATH:-}:" in
  *":$BIN_DIR:"*) ;;
  *)
    if [ "$LINK_BIN" -eq 1 ]; then
      say "Add to PATH: export PATH=\"$BIN_DIR:\$PATH\"" "加入 PATH：export PATH=\"$BIN_DIR:\$PATH\""
    fi
    ;;
esac
say "Run: swarm demo  (or: swarm)" "运行：swarm demo（或：swarm）"
