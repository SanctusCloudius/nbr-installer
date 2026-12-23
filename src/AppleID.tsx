import { useEffect, useRef, useState } from "react";
import "./AppleID.css";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { load } from "@tauri-apps/plugin-store";
import { Modal } from "./components/Modal";
import { toast } from "sonner";
import { anisetteCandidates, useAnisetteServer } from "./anisette";
import { useError } from "./ErrorContext";
import { Certificate } from "./pages/Certificates";
import { useTranslation } from "react-i18next";

const storePromise = load("data.json");

type TwoFactorParams = {
  lastError: string | null;
  // The last method failed, so a code cannot be submitted until another is chosen.
  unknown: boolean;
  sms: boolean;
  numbers: { id: number; lastTwoDigits: string }[];
  selectedNumberId: number | null;
};

type TwoFactorReply =
  | { kind: "code"; code: string }
  | { kind: "sms"; id: number }
  | { kind: "devices" }
  | { kind: "abort" };

export const AppleID = ({
  loggedInAs,
  setLoggedInAs,
  noKeyringAvailable,
}: {
  loggedInAs: string | null;
  setLoggedInAs: (id: string | null) => void;
  noKeyringAvailable: boolean;
}) => {
  const { t } = useTranslation();
  const [storedIds, setStoredIds] = useState<string[]>([]);
  const [forceUpdateIds, setForceUpdateIds] = useState<number>(0);
  const [emailInput, setEmailInput] = useState<string>("");
  const [passwordInput, setPasswordInput] = useState<string>("");
  const [saveCredentials, setSaveCredentials] = useState<boolean>(false);
  const [tfaParams, setTfaParams] = useState<TwoFactorParams | null>(null);
  const [tfaCode, setTfaCode] = useState<string>("");
  const [addAccountOpen, setAddAccountOpen] = useState<boolean>(false);
  const [anisetteServer, setAnisetteServer] = useAnisetteServer();
  const [certs, setCerts] = useState<Certificate[] | null>(null);
  const [selectedSerials, setSelectedSerials] = useState<string[]>([]);
  const [chooseCertsOpen, setChooseCertsOpen] = useState<boolean>(false);
  const { err } = useError();

  useEffect(() => {
    let getLoggedInAs = async () => {
      let account = await invoke<string | null>("logged_in_as");
      setLoggedInAs(account);
    };
    let getStoredIds = async () => {
      const store = await storePromise;
      let ids = (await store.get<string[]>("ids")) ?? [];
      setStoredIds(ids);
    };

    getLoggedInAs();
    getStoredIds();
  }, [forceUpdateIds]);

  useEffect(() => {
    setSelectedSerials(certs?.map((c) => c.serialNumber) ?? []);
  }, [certs]);

  const listenerAdded = useRef<boolean>(false);
  const unlisten = useRef<() => void>(() => {});

  useEffect(() => {
    if (!listenerAdded.current) {
      (async () => {
        const unlistenRequired = await listen<TwoFactorParams>(
          "2fa-required",
          (event) => {
            setTfaCode("");
            setTfaParams(event.payload);
          },
        );
        const unlistenClosed = await listen("2fa-closed", () =>
          setTfaParams(null),
        );
        unlisten.current = () => {
          unlistenRequired();
          unlistenClosed();
        };
      })();
      listenerAdded.current = true;
    }
    return () => {
      unlisten.current();
    };
  }, []);

  // The backend asks again if the code is wrong or another method is chosen.
  const replyToTwoFactor = async (reply: TwoFactorReply) => {
    await emit("2fa-reply", reply);
    setTfaParams(null);
    setTfaCode("");
  };

  const signIn = async (
    command: "login_new" | "login_stored",
    params: { [key: string]: unknown },
  ) => {
    const server = await invoke<string>(command, {
      ...params,
      anisetteServers: anisetteCandidates(anisetteServer),
    });
    if (server !== anisetteServer) {
      setAnisetteServer(server);
      toast.info(t("nbr.anisette_changed", { server }));
    }
  };

  const selectedNumber = tfaParams?.numbers.find(
    (n) => n.id === tfaParams.selectedNumberId,
  );

  const certListenerAdded = useRef<boolean>(false);
  const certUnlisten = useRef<() => void>(() => {});

  useEffect(() => {
    if (!certListenerAdded.current) {
      (async () => {
        const unlistenFn = await listen<Certificate[]>(
          "max-certs-reached",
          (certs) => {
            setCerts(certs.payload);
          },
        );
        certUnlisten.current = unlistenFn;
      })();
      certListenerAdded.current = true;
    }
    return () => {
      certUnlisten.current();
    };
  }, []);

  return (
    <>
      <div className="credentials-container">
        {loggedInAs && (
          <div className="logged-in-as card green">
            <div className="logged-info">
              <span className="logged-label">{t("apple_id.logged_in_as")}</span>
              <span className="logged-value">{loggedInAs}</span>
            </div>
            <div className="action-row">
              <button
                type="button"
                className="action-button danger"
                onClick={async () => {
                  let promise = async () => {
                    await invoke("invalidate_account");
                    setForceUpdateIds((v) => v + 1);
                  };
                  toast.promise(promise, {
                    loading: t("apple_id.signing_out"),
                    error: (e) => err(t("apple_id.sign_out_failed"), e),
                    success: t("apple_id.signed_out_success"),
                  });
                }}
              >
                {t("apple_id.sign_out")}
              </button>
            </div>
          </div>
        )}
        {storedIds.length > 0 && (
          <div className="stored-ids">
            <h3 style={{ margin: 0 }}>{t("apple_id.saved_logins")}</h3>
            <div className="stored-container card">
              {storedIds.map((id) => (
                <div key={id} className="stored">
                  <div className="stored-email">{id}</div>
                  <div className="action-row">
                    {!loggedInAs && (
                      <button
                        type="button"
                        className="action-button primary"
                        onClick={() => {
                          let promise = async () => {
                            await signIn("login_stored", { email: id });
                            setForceUpdateIds((v) => v + 1);
                          };
                          toast.promise(promise, {
                            loading: t("apple_id.logging_in"),
                            success: t("apple_id.logged_in_success"),
                            error: (e) => err(t("apple_id.login_failed"), e),
                          });
                        }}
                      >
                        {t("apple_id.sign_in")}
                      </button>
                    )}
                    <button
                      type="button"
                      className="action-button danger"
                      onClick={async () => {
                        let promise = async () => {
                          await invoke("delete_account", { email: id });
                          setForceUpdateIds((v) => v + 1);
                        };
                        toast.promise(promise, {
                          loading: t("apple_id.deleting"),
                          error: (e) => err(t("apple_id.deletion_failed"), e),
                          success: t("apple_id.deleted_success"),
                        });
                      }}
                    >
                      {t("common.delete")}
                    </button>
                  </div>
                </div>
              ))}
              {!addAccountOpen && (
                <div
                  className="stored add-account"
                  onClick={() => {
                    setAddAccountOpen(true);
                  }}
                >
                  {t("apple_id.add_account")}
                </div>
              )}
            </div>
          </div>
        )}
        {((loggedInAs === null && storedIds.length === 0) ||
          addAccountOpen) && (
          <div className="new-login">
            {storedIds.length > 0 && <h3>{t("apple_id.new_login")}</h3>}
            <form
              className="credentials"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!emailInput || !passwordInput) {
                  toast.warning(t("apple_id.enter_email_password"));
                  return;
                }
                // if (!emailInput.includes("@")) {
                //   toast.warning(t("apple_id.valid_email"));
                //   return;
                // }
                let promise = async () => {
                  await signIn("login_new", {
                    email: emailInput,
                    password: passwordInput,
                    saveCredentials: saveCredentials,
                  });
                  setForceUpdateIds((v) => v + 1);
                };
                toast.promise(promise, {
                  loading: t("apple_id.logging_in"),
                  success: t("apple_id.logged_in_success"),
                  error: (e) => err(t("apple_id.login_failed"), e),
                });
              }}
            >
              <input
                type="text"
                placeholder={t("apple_id.email_placeholder")}
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
              />
              <input
                type="password"
                placeholder={t("apple_id.password_placeholder")}
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
              />
              {noKeyringAvailable ? (
                <p className="settings-hint credentials-warning">
                  {t("apple_id.no_keyring_available")}
                </p>
              ) : (
                <div className="save-credentials">
                  <input
                    type="checkbox"
                    id="save-credentials"
                    checked={saveCredentials}
                    onChange={(e) => setSaveCredentials(e.target.checked)}
                  />
                  <label htmlFor="save-credentials">
                    {t("apple_id.save_credentials")}
                  </label>
                </div>
              )}
              <button type="submit">{t("apple_id.login")}</button>
              {addAccountOpen && storedIds.length > 0 && (
                <button
                  onClick={() => {
                    setAddAccountOpen(false);
                  }}
                >
                  {t("common.cancel")}
                </button>
              )}
            </form>
          </div>
        )}
      </div>
      <Modal sizeFit isOpen={tfaParams !== null} zIndex={2000}>
        <h2>{t("apple_id.two_factor_title")}</h2>
        {tfaParams?.lastError && (
          <p className="two-factor-error">{tfaParams.lastError}</p>
        )}
        {tfaParams?.unknown ? (
          <p>{t("apple_id.two_factor_choose_method")}</p>
        ) : (
          <>
            <p>
              {tfaParams?.sms
                ? t("apple_id.two_factor_sms_prompt", {
                    digits: selectedNumber?.lastTwoDigits ?? "",
                  })
                : t("apple_id.two_factor_prompt")}
            </p>
            {!tfaParams?.sms && (
              <p className="settings-hint two-factor-hint">
                {t("apple_id.two_factor_manual_hint")}
              </p>
            )}
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const code = tfaCode.replace(/\s/g, "");
                if (!/^\d{6}$/.test(code)) {
                  toast.warning(t("apple_id.valid_6digit"));
                  return;
                }
                await replyToTwoFactor({ kind: "code", code });
              }}
            >
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder={t("apple_id.verification_placeholder")}
                value={tfaCode}
                onChange={(e) => setTfaCode(e.target.value)}
                style={{ marginRight: "0.5em" }}
              />
              <button type="submit">{t("apple_id.submit")}</button>
            </form>
          </>
        )}
        <div className="two-factor-methods">
          {tfaParams?.numbers.map((number) => (
            <button
              key={number.id}
              type="button"
              className="action-button primary"
              onClick={() => replyToTwoFactor({ kind: "sms", id: number.id })}
            >
              {t("apple_id.two_factor_send_sms", {
                digits: number.lastTwoDigits,
              })}
            </button>
          ))}
          <button
            type="button"
            className="action-button primary"
            onClick={() => replyToTwoFactor({ kind: "devices" })}
          >
            {t("apple_id.two_factor_send_devices")}
          </button>
          <button
            type="button"
            className="action-button danger"
            onClick={() => replyToTwoFactor({ kind: "abort" })}
          >
            {t("common.cancel")}
          </button>
        </div>
      </Modal>
      <Modal sizeFit isOpen={certs !== null} zIndex={2000}>
        <h2 className="cert-header">{t("apple_id.max_certs_title")}</h2>
        <p className="certs-desc">{t("apple_id.max_certs_desc")}</p>
        <p
          className="certs-see"
          role="button"
          tabIndex={0}
          onClick={() => setChooseCertsOpen((v) => !v)}
        >
          {chooseCertsOpen
            ? t("apple_id.hide_certificate_list")
            : t("apple_id.choose_what_to_revoke")}
        </p>
        {chooseCertsOpen && certs && (
          <div className="certs-list">
            {certs.map((cert) => (
              <div
                key={cert.serialNumber}
                className="cert-item"
                onClick={() => {
                  setSelectedSerials((prev) => {
                    if (prev.includes(cert.serialNumber)) {
                      return prev.filter((s) => s !== cert.serialNumber);
                    } else {
                      return [...prev, cert.serialNumber];
                    }
                  });
                }}
              >
                <input
                  type="checkbox"
                  id={cert.serialNumber}
                  name={cert.serialNumber}
                  value={cert.serialNumber}
                  checked={selectedSerials.includes(cert.serialNumber)}
                />
                <label htmlFor={cert.serialNumber}>
                  {cert.name} - {cert.machineName}
                </label>
              </div>
            ))}
          </div>
        )}
        <div className="certs-buttons">
          <button
            className="action-button primary"
            onClick={async () => {
              await emit(
                "max-certs-response",
                selectedSerials.length > 0 ? selectedSerials : null,
              );
              setCerts(null);
              setChooseCertsOpen(false);
            }}
          >
            {t("apple_id.continue")}
          </button>
          <button
            className="action-button danger"
            onClick={async () => {
              await emit("max-certs-response", null);
              setCerts(null);
              setChooseCertsOpen(false);
            }}
          >
            {t("common.cancel")}
          </button>
        </div>
      </Modal>
    </>
  );
};
