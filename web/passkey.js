import { learn, t } from "./say.js";

learn({
  "Open this notice with swarm open {id} to use a passkey.": "请用 swarm open {id} 打开这条通知，再使用通行密钥。",
  "This browser cannot confirm a passkey.": "这个浏览器无法使用通行密钥。",
  "Passkey confirmation was cancelled. Your answer has not been sent.": "已取消通行密钥验证。答复还没有发出。",
  "Passkey confirmation failed. Your answer has not been sent.": "通行密钥验证失败。答复还没有发出。"
});

const decode = s => Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
const encode = data => btoa(String.fromCharCode(...new Uint8Array(data))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

export async function confirmation(operation, post) {
  if (location.protocol !== "https:" && location.hostname !== "localhost")
    return { say: t("Open this notice with swarm open {id} to use a passkey.", { id: operation.id }) };
  if (!window.PublicKeyCredential || !navigator.credentials) return { say: t("This browser cannot confirm a passkey.") };
  const request = await post({ verb: "passkey.begin", key: crypto.randomUUID(), args: { id: operation.id, operation } });
  if (request.status !== 200) return { say: request.say || t("Passkey confirmation failed. Your answer has not been sent.") };
  const { origin, rpId, challenge, create, account, handle } = request;
  try {
    if (origin !== location.origin || rpId !== location.hostname) throw Error("address changed");
    let id = request.credential, registration;
    if (create) {
      const key = await navigator.credentials.create({ publicKey: {
        challenge: decode(create), rp: { id: rpId, name: "Orbit Swarm" },
        user: { id: decode(handle), name: account, displayName: account },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }], attestation: "none",
        authenticatorSelection: { userVerification: "required", residentKey: "preferred" }, timeout: 60000
      } });
      id = key.id;
      registration = { client: encode(key.response.clientDataJSON), auth: encode(key.response.getAuthenticatorData()), key: encode(key.response.getPublicKey()) };
    }
    const key = await navigator.credentials.get({ publicKey: {
      challenge: decode(challenge), rpId, allowCredentials: [{ type: "public-key", id: decode(id) }],
      userVerification: "required", timeout: 60000
    } });
    const { clientDataJSON, authenticatorData, signature } = key.response;
    return { assertion: JSON.stringify({ id: key.id, client: encode(clientDataJSON), auth: encode(authenticatorData), signature: encode(signature), registration }) };
  } catch (error) {
    return { say: t(/^(NotAllowed|Abort)Error$/.test(error.name)
      ? "Passkey confirmation was cancelled. Your answer has not been sent."
      : "Passkey confirmation failed. Your answer has not been sent.") };
  }
}
