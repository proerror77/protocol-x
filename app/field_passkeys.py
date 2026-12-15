"""WebAuthn registration and sign-in against the existing field roster."""
import base64
import ipaddress
import json
import os
import re
import secrets
from uuid import uuid4

from fastapi import HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse
from pydantic import Field, UUID4, field_validator

from .field import InviteInput, client_ip, digest, expiry, stamp
from .field_email import email_grant_person
from .models import StrictModel

ANDROID_PACKAGE = "com.mandonothing.ops"
CACHE_HEADERS = {"Cache-Control": "no-store"}
PAGE_HEADERS = {
    **CACHE_HEADERS, "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
                               "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
}

WEB_PASSKEY_HTML = """<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Protocol X Passkey 验证</title>
<style>
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center;
         background:#0b1120; color:#f1f5f9; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; padding:24px; }
  .card { width:100%; max-width:420px; background:#111827; border:1px solid #1e293b; border-radius:18px; padding:28px 24px; box-sizing:border-box; }
  h1 { margin:0 0 8px; font-size:20px; font-weight:700; }
  p { margin:0 0 20px; font-size:14px; line-height:1.6; color:#94a3b8; }
  .status { min-height:22px; margin-bottom:18px; font-size:14px; color:#cbd5e1; word-break:break-word; }
  .status.err { color:#f87171; }
  .status.ok { color:#34d399; }
  button, a.btn { display:block; width:100%; box-sizing:border-box; text-align:center; text-decoration:none;
                  border:none; border-radius:12px; padding:14px 16px; font-size:15px; font-weight:600; cursor:pointer; }
  .primary { background:#2563eb; color:#ffffff; }
  .primary:disabled { opacity:0.55; cursor:default; }
  .secondary { margin-top:10px; background:#1e293b; color:#e2e8f0; }
  .hidden { display:none !important; }
</style>
</head>
<body>
<div class="card">
  <h1 id="title">Protocol X Passkey</h1>
  <p id="subtitle">使用设备锁屏或生物识别完成身份验证，验证成功后将自动返回 Protocol X 应用。</p>
  <div id="status" class="status" role="status">准备中…</div>
  <p id="remaining" role="timer" hidden></p>
  <button id="action" class="primary" type="button">使用 Passkey 验证</button>
  <a id="returnBtn" class="btn primary hidden" href="#">返回 Protocol X</a>
</div>
<script>
(() => {
  const params = new URLSearchParams(location.search);
  const mode = params.get("mode") === "register" ? "register" : "login";
  const state = params.get("state") || "";
  const invite = location.hash.slice(1);
  history.replaceState(null, "", location.pathname);
  const titleEl = document.getElementById("title");
  const statusEl = document.getElementById("status");
  const actionBtn = document.getElementById("action");
  const returnBtn = document.getElementById("returnBtn");

  titleEl.textContent = mode === "register" ? "创建 Protocol X Passkey" : "使用 Passkey 登录";
  actionBtn.textContent = mode === "register" ? "创建 Passkey" : "使用 Passkey 登录";

  function setStatus(msg, cls) {
    statusEl.textContent = msg;
    statusEl.className = "status" + (cls ? " " + cls : "");
  }

  // This clock is only a UX hint. The app verifies the original request and
  // the server enforces the single-use grant's expiry independently.
  const remaining = document.getElementById("remaining");
  const opened = Date.now();
  const launch = params.get("started_ms");
  const started = launch === null ? opened : Number(launch);
  let deadline = state.startsWith("v2_") ? started + 300000 : Infinity;
  if (state.startsWith("v2_") && (!Number.isSafeInteger(started) || started > opened)) deadline = 0;
  const pending = new AbortController();
  let timer;

  function checkTime() {
    if (deadline === Infinity) return true;
    if (pending.signal.aborted) return false;
    const seconds = Math.ceil((deadline - Date.now()) / 1000);
    if (seconds <= 0) {
      clearInterval(timer);
      pending.abort();
      remaining.hidden = true;
      actionBtn.disabled = true;
      returnBtn.classList.add("hidden");
      returnBtn.removeAttribute("href");
      setStatus("本次验证已过期。请返回 Protocol X 应用，重新发起 Passkey 验证。", "err");
      return false;
    }
    remaining.hidden = false;
    remaining.textContent = "请在 " + Math.floor(seconds / 60) + " 分 " + (seconds % 60) + " 秒内返回应用";
    return true;
  }

  function b64uToBuf(str) {
    const pad = "=".repeat((4 - (str.length % 4)) % 4);
    const b64 = (str + pad).replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function bufToB64u(buf) {
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
  }

  async function postJson(url, body) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "omit",
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || "服务器验证失败 (" + res.status + ")");
    return data;
  }

  async function runAuth() {
    if (!checkTime()) return;
    if (!window.PublicKeyCredential || !navigator.credentials) {
      setStatus("当前浏览器不支持 Passkey，请使用 Chrome 或系统浏览器打开。", "err");
      return;
    }
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(state)) {
      setStatus("登录参数缺失，请返回 Protocol X 应用重新发起。", "err");
      return;
    }
    if (mode === "register" && !/^[A-Za-z0-9_-]{22,128}$/.test(invite)) {
      setStatus("激活令牌缺失，请重新打开邀请或邮件链接。", "err");
      return;
    }
    actionBtn.disabled = true;
    setStatus("正在向服务器请求验证参数…");
    try {
      let credentialJson;
      let ceremony;
      if (mode === "register") {
        const start = await postJson("/api/field/passkeys/register/options", { code: invite });
        if (!checkTime()) return;
        ceremony = start.ceremony;
        const pub = start.options;
        pub.challenge = b64uToBuf(pub.challenge);
        pub.user.id = b64uToBuf(pub.user.id);
        if (Array.isArray(pub.excludeCredentials)) {
          pub.excludeCredentials = pub.excludeCredentials.map(c => ({ ...c, id: b64uToBuf(c.id) }));
        }
        setStatus("请在系统弹窗中完成指纹 / 锁屏验证…");
        const cred = await navigator.credentials.create({ publicKey: pub, signal: pending.signal });
        if (!cred) throw new Error("未获取到 Passkey 凭据");
        credentialJson = {
          id: cred.id,
          rawId: bufToB64u(cred.rawId),
          type: cred.type,
          response: {
            clientDataJSON: bufToB64u(cred.response.clientDataJSON),
            attestationObject: bufToB64u(cred.response.attestationObject),
            transports: typeof cred.response.getTransports === "function" ? cred.response.getTransports() : [],
          },
          clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
        };
      } else {
        const start = await postJson("/api/field/passkeys/login/options", {});
        if (!checkTime()) return;
        ceremony = start.ceremony;
        const pub = start.options;
        pub.challenge = b64uToBuf(pub.challenge);
        if (Array.isArray(pub.allowCredentials)) {
          pub.allowCredentials = pub.allowCredentials.map(c => ({ ...c, id: b64uToBuf(c.id) }));
        }
        setStatus("请在系统弹窗中选择 Passkey 并完成验证…");
        const cred = await navigator.credentials.get({ publicKey: pub, signal: pending.signal });
        if (!cred) throw new Error("未获取到 Passkey 凭据");
        credentialJson = {
          id: cred.id,
          rawId: bufToB64u(cred.rawId),
          type: cred.type,
          response: {
            clientDataJSON: bufToB64u(cred.response.clientDataJSON),
            authenticatorData: bufToB64u(cred.response.authenticatorData),
            signature: bufToB64u(cred.response.signature),
            userHandle: cred.response.userHandle ? bufToB64u(cred.response.userHandle) : null,
          },
          clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
        };
      }
      if (!checkTime()) return;
      setStatus("正在完成服务端校验…");
      const verifyBody = { ceremony, credential: credentialJson, handoff_state: state };
      if (mode === "register") verifyBody.invite_code = invite;
      const submitted = Date.now();
      const verified = await postJson(
        mode === "register" ? "/api/field/passkeys/register/verify" : "/api/field/passkeys/login/verify",
        verifyBody
      );
      if (verified.state !== state || !verified.handoff_code) throw new Error("请返回应用重新登录");
      // Bound the manual return link by both lifetimes, including network delay.
      deadline = Math.min(deadline, submitted + 120000);
      if (!checkTime()) return;
      const callback = "passkey-callback?code=" + encodeURIComponent(verified.handoff_code) +
        "&state=" + encodeURIComponent(state);
      // Older releases have no verifier. Target only the official application for those callbacks.
      const callbackUrl = state.startsWith("v2_") ? "protocolx://" + callback :
        "intent://" + callback + "#Intent;scheme=protocolx;package=com.mandonothing.ops;end";
      returnBtn.href = callbackUrl;
      returnBtn.classList.remove("hidden");
      actionBtn.classList.add("hidden");
      setStatus("验证成功，正在返回 Protocol X…", "ok");
      window.location.replace(callbackUrl);
    } catch (err) {
      if (!checkTime()) return;
      actionBtn.disabled = false;
      if (err && err.name === "NotAllowedError") {
        setStatus("已取消验证或未找到匹配的 Passkey，点击下方按钮可重试。", "err");
      } else {
        setStatus((err && err.message) ? err.message : "Passkey 验证失败，请重试。", "err");
      }
    }
  }

  actionBtn.addEventListener("click", runAuth);
  setStatus("点击下方按钮开始 Passkey 验证。");
  returnBtn.addEventListener("click", event => {
    if (!checkTime()) event.preventDefault();
  });
  window.addEventListener("pageshow", checkTime);
  document.addEventListener("visibilitychange", checkTime);
  if (checkTime()) timer = setInterval(checkTime, 1000);
})();
</script>
</body>
</html>
"""


class Ceremony(StrictModel):
    ceremony: UUID4
    credential: dict
    invite_code: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{22,128}$")
    handoff_state: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{16,128}$")

    @field_validator("credential")
    @classmethod
    def credential_size(cls, value):
        if len(json.dumps(value)) > 24000:
            raise ValueError("Passkey 响应过大")
        return value


class HandoffExchange(StrictModel):
    code: str = Field(pattern=r"^[A-Za-z0-9_-]{22,128}$")
    state: str = Field(pattern=r"^[A-Za-z0-9_-]{16,128}$")
    verifier: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{43,128}$")


def register_field_passkeys(app, field):
    rp_id = os.getenv("OPS_PASSKEY_RP_ID", "").strip().lower()
    certificate = os.getenv("OPS_PASSKEY_ANDROID_SHA256", "").replace(":", "").strip().upper()
    if field.email_enrollment and not rp_id:
        raise ValueError("Email enrollment requires a Passkey RP ID and Android signing certificate.")
    if rp_id or certificate:
        try:
            ipaddress.ip_address(rp_id)
        except ValueError:
            pass
        else:
            raise ValueError("Passkey RP ID must be a DNS hostname.")
        label = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
        if (not field.enabled or len(rp_id) > 253 or not re.fullmatch(rf"(?:{label}\.)+{label}", rp_id)
                or not re.fullmatch(r"[0-9A-F]{64}", certificate)):
            raise ValueError("Configure a field pilot, a DNS Passkey RP ID and the approved Android signing SHA-256.")
    app.state.passkey_rp_id = rp_id

    @app.get("/api/field/passkeys")
    def status():
        return JSONResponse({"enabled": bool(rp_id), "email_enrollment": field.email_enrollment}, headers=CACHE_HEADERS)

    if not rp_id:
        return

    from webauthn import (generate_authentication_options, generate_registration_options, options_to_json,
                          verify_authentication_response, verify_registration_response)
    from webauthn.helpers import base64url_to_bytes, bytes_to_base64url
    from webauthn.helpers.exceptions import WebAuthnException
    from webauthn.helpers.structs import AuthenticatorSelectionCriteria, ResidentKeyRequirement, UserVerificationRequirement

    web_origin = f"https://{rp_id}"
    android_origin = "android:apk-key-hash:" + bytes_to_base64url(bytes.fromhex(certificate))
    store = field.store
    with store.connect(write=True) as conn:
        conn.execute("""CREATE TABLE IF NOT EXISTS field_passkey_ceremonies (
            id TEXT PRIMARY KEY, operation TEXT NOT NULL, address TEXT NOT NULL, challenge TEXT NOT NULL,
            invite_hash TEXT, expires_at TEXT NOT NULL, used_at TEXT
        )""")
        conn.execute("CREATE INDEX IF NOT EXISTS field_passkey_ceremony_address ON field_passkey_ceremonies(address)")

    @app.get("/passkey/auth")
    def web_passkey_page():
        return HTMLResponse(WEB_PASSKEY_HTML, headers=PAGE_HEADERS)

    @app.get("/.well-known/assetlinks.json")
    def assetlinks():
        fingerprint = ":".join(certificate[i:i + 2] for i in range(0, len(certificate), 2))
        return [{"relation": ["delegate_permission/common.get_login_creds", "delegate_permission/common.handle_all_urls"],
                 "target": {"namespace": "android_app", "package_name": ANDROID_PACKAGE,
                            "sha256_cert_fingerprints": [fingerprint]}}]

    def finish_session(conn, person, credential_id, state):
        if not state:
            return field.issue_session(conn, person, auth_method="passkey")
        # Only the app can redeem this short-lived grant. Do not issue a session
        # (or revoke the existing one) until the user returns to the app.
        code = secrets.token_urlsafe(32)
        conn.execute("DELETE FROM field_passkey_grants WHERE expires_at<=? OR person_id=?", (stamp(), person["id"]))
        conn.execute("""INSERT INTO field_passkey_grants(code_hash,person_id,state_hash,credential_id,expires_at)
                        VALUES (?,?,?,?,?)""", (digest(code), person["id"], digest(state), credential_id, expiry(2)))
        return JSONResponse({"handoff_code": code, "state": state}, headers=CACHE_HEADERS)

    @app.post("/api/field/passkeys/handoff/exchange")
    def handoff_exchange(body: HandoffExchange):
        # v2 binds redemption to the random verifier kept on the initiating device.
        if body.state.startswith("v2_") and (not body.verifier or
                not secrets.compare_digest(body.state, "v2_" + digest(body.verifier))):
            raise HTTPException(401, "Passkey 登录凭据已过期或无效，请重试")
        with store.connect(write=True) as conn:
            grant = conn.execute("""DELETE FROM field_passkey_grants
                WHERE code_hash=? AND state_hash=? AND expires_at>? RETURNING person_id,credential_id""",
                (digest(body.code), digest(body.state), stamp())).fetchone()
            if not grant:
                raise HTTPException(401, "Passkey 登录凭据已过期或无效，请重试")
            person = conn.execute("""SELECT p.* FROM field_people p JOIN field_passkeys k ON k.person_id=p.id
                WHERE p.id=? AND k.id=?
                AND NOT EXISTS (SELECT 1 FROM field_suspensions s WHERE s.person_id=p.id)
                AND EXISTS (SELECT 1 FROM field_members m JOIN field_channels c ON c.id=m.channel_id
                            WHERE m.person_id=p.id AND c.kind='group')""",
                (grant["person_id"], grant["credential_id"])).fetchone()
            if not person:
                raise HTTPException(401, "Passkey 无效或登录已停用")
            return field.issue_session(conn, person, auth_method="passkey")

    def begin(conn, request, operation, challenge, options, invite_hash=None):
        address = client_ip(request)
        conn.execute("DELETE FROM field_passkey_ceremonies WHERE expires_at<=?", (stamp(),))
        count = conn.execute("SELECT count(*) AS n FROM field_passkey_ceremonies WHERE address=?", (address,)).fetchone()
        if count["n"] >= 40:
            raise HTTPException(429, "请求过多，请稍后再试")
        ceremony = str(uuid4())
        conn.execute("""INSERT INTO field_passkey_ceremonies(id,operation,address,challenge,invite_hash,expires_at)
                        VALUES (?,?,?,?,?,?)""", (ceremony, operation, address, bytes_to_base64url(challenge),
                                                  invite_hash, expiry(4)))
        return JSONResponse({"ceremony": ceremony, "options": json.loads(options_to_json(options))}, headers=CACHE_HEADERS)

    def challenge_for(conn, body, operation, invite_hash):
        row = conn.execute("""SELECT * FROM field_passkey_ceremonies WHERE id=? AND operation=? AND used_at IS NULL
                              AND expires_at>?""", (str(body.ceremony), operation, stamp())).fetchone()
        if not row or row["invite_hash"] != invite_hash:
            raise HTTPException(409, "此登录操作已失效，请重试")
        return base64url_to_bytes(row["challenge"])

    def consume(conn, body):
        conn.execute("UPDATE field_passkey_ceremonies SET used_at=? WHERE id=?", (stamp(), str(body.ceremony)))

    def registration_person(conn, code):
        return email_grant_person(conn, code) if field.email_enrollment else field.available_invite(conn, code)

    @app.post("/api/field/passkeys/register/options")
    def register_options(body: InviteInput, request: Request):
        with store.connect(write=True) as conn:
            person = registration_person(conn, body.code)
            challenge = secrets.token_bytes(32)
            options = generate_registration_options(
                rp_id=rp_id, rp_name="Protocol X", user_name=person["callsign"], user_id=person["id"].encode(),
                user_display_name=person["name"], challenge=challenge,
                authenticator_selection=AuthenticatorSelectionCriteria(
                    resident_key=ResidentKeyRequirement.REQUIRED, user_verification=UserVerificationRequirement.REQUIRED),
            )
            return begin(conn, request, "register", challenge, options, digest(body.code))

    @app.post("/api/field/passkeys/register/verify")
    def register_verify(body: Ceremony):
        if not body.invite_code:
            raise HTTPException(422, "请先完成首次登录验证")
        invite_hash = digest(body.invite_code)
        with store.connect(write=True) as conn:
            person = registration_person(conn, body.invite_code)
            challenge = challenge_for(conn, body, "register", invite_hash)
            try:
                verified = verify_registration_response(credential=body.credential, expected_challenge=challenge,
                    expected_rp_id=rp_id, expected_origin=web_origin if body.handoff_state else android_origin, require_user_verification=True)
            except (WebAuthnException, ValueError, TypeError, KeyError) as error:
                raise HTTPException(401, "Passkey 登记验证失败，请重试") from error
            credential_id = bytes_to_base64url(verified.credential_id)
            if conn.execute("SELECT 1 FROM field_passkeys WHERE id=?", (credential_id,)).fetchone():
                raise HTTPException(409, "这个 Passkey 已登记，请使用 Passkey 登录")
            conn.execute("INSERT INTO field_passkeys VALUES (?,?,?,?,?)",
                         (credential_id, person["id"], verified.credential_public_key, verified.sign_count, stamp()))
            if field.email_enrollment:
                conn.execute("DELETE FROM field_email_links WHERE person_id=?", (person["id"],))
            else:
                conn.execute("UPDATE field_invites SET used_at=? WHERE token_hash=?", (stamp(), invite_hash))
            consume(conn, body)
            return finish_session(conn, person, credential_id, body.handoff_state)

    @app.post("/api/field/passkeys/login/options")
    def login_options(request: Request):
        challenge = secrets.token_bytes(32)
        options = generate_authentication_options(
            rp_id=rp_id, challenge=challenge, user_verification=UserVerificationRequirement.REQUIRED)
        with store.connect(write=True) as conn:
            return begin(conn, request, "login", challenge, options)

    @app.post("/api/field/passkeys/login/verify")
    def login_verify(body: Ceremony):
        if body.invite_code is not None:
            raise HTTPException(422, "请重新打开 Passkey 登录")
        credential_id = body.credential.get("id")
        if not isinstance(credential_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{8,1500}", credential_id):
            raise HTTPException(401, "Passkey 无效或登录已停用")
        with store.connect(write=True) as conn:
            challenge = challenge_for(conn, body, "login", None)
            key = conn.execute("""SELECT k.*,p.name,p.callsign,p.role FROM field_passkeys k
                JOIN field_people p ON p.id=k.person_id
                WHERE k.id=? AND NOT EXISTS (SELECT 1 FROM field_suspensions s WHERE s.person_id=p.id)
                AND EXISTS (SELECT 1 FROM field_members m JOIN field_channels c ON c.id=m.channel_id
                            WHERE m.person_id=p.id AND c.kind='group')""", (credential_id,)).fetchone()
            if key is None:
                raise HTTPException(401, "Passkey 无效或登录已停用")
            expected_handle = bytes_to_base64url(key["person_id"].encode())
            response = body.credential.get("response")
            if not isinstance(response, dict) or response.get("userHandle") != expected_handle:
                raise HTTPException(401, "Passkey 无法匹配人员名单")
            try:
                verified = verify_authentication_response(credential=body.credential, expected_challenge=challenge,
                    expected_rp_id=rp_id, expected_origin=web_origin if body.handoff_state else android_origin, credential_public_key=key["public_key"],
                    credential_current_sign_count=key["sign_count"], require_user_verification=True)
            except (WebAuthnException, ValueError, TypeError, KeyError) as error:
                raise HTTPException(401, "Passkey 登录验证失败，请重试") from error
            conn.execute("UPDATE field_passkeys SET sign_count=? WHERE id=?", (verified.new_sign_count, credential_id))
            consume(conn, body)
            return finish_session(conn, {**dict(key), "id": key["person_id"]}, credential_id, body.handoff_state)
