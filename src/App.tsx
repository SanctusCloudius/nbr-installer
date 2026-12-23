import { useCallback, useEffect, useRef, useState } from "react";
import "./App.css";
import { AppleID } from "./AppleID";
import { Device, DeviceInfo } from "./Device";
import { invoke } from "@tauri-apps/api/core";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  installGameOperation,
  sideloadOperation,
  installSideStoreOperation,
  installLiveContainerOperation,
  Operation,
  OperationState,
  OperationUpdate,
} from "./components/operations";
import { listen } from "@tauri-apps/api/event";
import OperationView from "./components/OperationView";
import { toast } from "sonner";
import { Modal } from "./components/Modal";
import { Certificates } from "./pages/Certificates";
import { AppIds } from "./pages/AppIds";
import { Settings } from "./pages/Settings";
import { Pairing } from "./pages/Pairing";
import { getVersion } from "@tauri-apps/api/app";
import { checkForUpdates } from "./update";
import { Game } from "./pages/Game";
import { Guide } from "./pages/Guide";
import {
  FaChevronRight,
  FaCircleUser,
  FaCubes,
  FaDiscord,
  FaGamepad,
  FaGear,
  FaRotateRight,
  FaScrewdriverWrench,
} from "react-icons/fa6";
import { useTranslation } from "react-i18next";
import { usePlatform } from "./PlatformContext";
import { AppError } from "./errors";

const DISCORD_URL = "https://discord.com/invite/nbrevival";

type Pane = "account" | "game" | "apps" | "tools" | "settings";

function App() {
  const { t } = useTranslation();

  const [operationState, setOperationState] = useState<OperationState | null>(
    null,
  );
  const [loggedInAs, setLoggedInAs] = useState<string | null>(null);
  const [selectedDevice, setSelectedDevice] = useState<DeviceInfo | null>(null);
  const [openModal, setOpenModal] = useState<
    null | "certificates" | "appids" | "pairing" | "guide"
  >(null);
  const [version, setVersion] = useState<string>("");
  const [gameVersion, setGameVersion] = useState<string | null>(null);
  const [pane, setPane] = useState<Pane>("game");
  const [installCount, setInstallCount] = useState(0);

  const refreshDevicesRef = useRef<(() => void) | null>(null);

  const [noKeyringAvailable, setNoKeyringAvailable] = useState<boolean>(false);
  const { platform } = usePlatform();

  const checkKeyring = useCallback(async () => {
    try {
      let available = await invoke<boolean>("keyring_available");
      setNoKeyringAvailable(!available);
    } catch (e) {
      console.error("Unable to check keyring availability:", e);
      setNoKeyringAvailable(true);
    }
  }, []);

  useEffect(() => {
    checkKeyring();
  }, [checkKeyring]);

  useEffect(() => {
    const fetchVersion = async () => {
      const version = await getVersion();
      setVersion(version);
    };
    fetchVersion();
  }, []);

  useEffect(() => {
    checkForUpdates();
  }, []);

  useEffect(() => {
    // Only used for display: installing looks up the current build again.
    invoke<{ version: string }>("latest_game")
      .then((game) => setGameVersion(game.version))
      .catch((e) => console.error("Unable to look up the game version:", e));
  }, []);

  const shortcutLabel = useCallback(
    (mac: string, windows: string, linux?: string) => {
      if (platform === "mac") return mac;
      if (platform === "linux") return linux ?? windows;
      return windows;
    },
    [platform],
  );

  const startOperation = useCallback(
    async (
      operation: Operation,
      params: { [key: string]: any },
    ): Promise<void> => {
      setOperationState({
        current: operation,
        started: [],
        failed: [],
        completed: [],
        progress: {},
      });
      return new Promise<void>(async (resolve, reject) => {
        const unlistenFn = await listen<OperationUpdate>(
          "operation_" + operation.id,
          (event) => {
            setOperationState((old) => {
              if (old == null) return null;
              if (event.payload.updateType === "started") {
                return {
                  ...old,
                  started: [...old.started, event.payload.stepId],
                };
              } else if (event.payload.updateType === "finished") {
                return {
                  ...old,
                  completed: [...old.completed, event.payload.stepId],
                };
              } else if (event.payload.updateType === "progress") {
                return {
                  ...old,
                  progress: {
                    ...old.progress,
                    [event.payload.stepId]: event.payload.percent,
                  },
                };
              } else if (event.payload.updateType === "failed") {
                return {
                  ...old,
                  failed: [
                    ...old.failed,
                    {
                      stepId: event.payload.stepId,
                      extraDetails: event.payload.extraDetails,
                    },
                  ],
                };
              }
              return old;
            });
          },
        );
        try {
          await invoke(operation.id + "_operation", params);
          unlistenFn();
          resolve();
        } catch (e) {
          unlistenFn();
          reject(e);
        }
      });
    },
    [setOperationState],
  );

  const ensuredLoggedIn = useCallback((): boolean => {
    if (loggedInAs) return true;
    toast.error(t("app.must_be_logged_in"));
    setPane("account");
    return false;
  }, [loggedInAs, t]);

  const ensureSelectedDevice = useCallback((): boolean => {
    if (selectedDevice) return true;
    toast.error(t("app.must_select_device"));
    setPane("game");
    return false;
  }, [selectedDevice, t]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === undefined) return;
      const key = event.key.toLowerCase();
      const primaryPressed = platform === "mac" ? event.metaKey : event.ctrlKey;
      if (!primaryPressed) return;

      if (!event.shiftKey && key === "p") {
        event.preventDefault();
        if (!ensureSelectedDevice()) return;
        setOpenModal("pairing");
      } else if (event.shiftKey && key === "c") {
        event.preventDefault();
        if (!ensuredLoggedIn()) return;
        setOpenModal("certificates");
      } else if (event.shiftKey && key === "a") {
        event.preventDefault();
        if (!ensuredLoggedIn()) return;
        setOpenModal("appids");
      } else if (!event.shiftKey && key === "r") {
        event.preventDefault();
        refreshDevicesRef.current?.();
      }
    };

    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [platform, ensureSelectedDevice, ensuredLoggedIn]);

  const registerRefresh = useCallback((fn?: () => void) => {
    refreshDevicesRef.current = fn ?? null;
  }, []);

  const runInstall = async (
    operation: Operation,
    params: { [key: string]: any },
  ) => {
    if (!ensuredLoggedIn() || !ensureSelectedDevice()) return;
    try {
      await startOperation(operation, params);
    } catch (e) {
      const error = e as AppError;
      console.log(error.type);
      console.error(error.message);
    }
    setInstallCount((count) => count + 1);
  };

  const importIpa = async () => {
    if (!ensuredLoggedIn() || !ensureSelectedDevice()) return;
    const path = await openFileDialog({
      multiple: false,
      filters: [{ name: t("app.ipa_files"), extensions: ["ipa"] }],
    });
    if (!path) return;
    await runInstall(sideloadOperation, { appPath: path as string });
  };

  const paneTitles: Record<Pane, string> = {
    account: t("app.section_account"),
    game: t("nbr.game"),
    apps: t("nbr.other_apps"),
    tools: t("app.section_management"),
    settings: t("app.settings"),
  };

  const navItems = [
    { id: "game", Icon: FaGamepad },
    { id: "apps", Icon: FaCubes },
    { id: "tools", Icon: FaScrewdriverWrench },
    { id: "settings", Icon: FaGear },
  ] as const;

  const otherApps = [
    {
      label: t("app.sidestore_stable"),
      operation: installSideStoreOperation,
      params: { nightly: false, liveContainer: false },
    },
    {
      label: t("app.sidestore_nightly"),
      operation: installSideStoreOperation,
      params: { nightly: true, liveContainer: false },
    },
    {
      label: t("app.livecontainer_sidestore_stable"),
      operation: installLiveContainerOperation,
      params: { nightly: false, liveContainer: true },
    },
    {
      label: t("app.livecontainer_sidestore_nightly"),
      operation: installLiveContainerOperation,
      params: { nightly: true, liveContainer: true },
    },
  ];

  const tools = [
    {
      label: t("app.manage_pairing_file"),
      shortcut: shortcutLabel("⌘P", "Ctrl+P"),
      open: () => ensureSelectedDevice() && setOpenModal("pairing"),
    },
    {
      label: t("app.certificates"),
      shortcut: shortcutLabel("⌘⇧C", "Ctrl+Shift+C"),
      open: () => ensuredLoggedIn() && setOpenModal("certificates"),
    },
    {
      label: t("app.app_ids"),
      shortcut: shortcutLabel("⌘⇧A", "Ctrl+Shift+A"),
      open: () => ensuredLoggedIn() && setOpenModal("appids"),
    },
  ];

  return (
    <main className={`window ${platform}`}>
      <nav className="sidebar">
        {platform === "mac" && (
          <div className="traffic-lights" data-tauri-drag-region />
        )}
        <button
          className="nav-item nav-account"
          aria-current={pane === "account" ? "page" : undefined}
          onClick={() => setPane("account")}
        >
          <FaCircleUser className="avatar" aria-hidden="true" />
          <div className="row-text">
            <span>{loggedInAs ?? t("nbr.sign_in_row")}</span>
            <span className="row-detail">
              {loggedInAs ? t("apple_id.title") : t("nbr.sign_in_hint")}
            </span>
          </div>
        </button>
        {navItems.map(({ id, Icon }) => (
          <button
            key={id}
            className="nav-item"
            aria-current={pane === id ? "page" : undefined}
            onClick={() => setPane(id)}
          >
            <Icon className="nav-icon" aria-hidden="true" />
            {paneTitles[id]}
          </button>
        ))}
        <button
          className="nav-item nav-discord"
          onClick={() =>
            openUrl(DISCORD_URL).catch((error) => {
              console.error("Failed to open the Discord link", error);
              toast.error(t("nbr.open_discord_failed"));
            })
          }
        >
          <FaDiscord className="nav-icon" aria-hidden="true" />
          {t("nbr.discord")}
        </button>
        <div className="sidebar-footer">
          NBR Installer {version}
          <br />
          <span
            role="link"
            className="error-link"
            onClick={async () => {
              try {
                await openUrl("https://github.com/nab138/iloader");
              } catch (error) {
                console.error("Failed to open GitHub link", error);
                toast.error(t("app.open_github_failed"));
              }
            }}
          >
            {t("nbr.based_on")}
          </span>
        </div>
      </nav>
      <div className="content">
        <header className="toolbar" data-tauri-drag-region>
          <h1 data-tauri-drag-region>{paneTitles[pane]}</h1>
          {pane === "game" && (
            <button
              className="toolbar-button"
              title={`${t("app.refresh_devices")} (${shortcutLabel("⌘R", "Ctrl+R")})`}
              aria-label={t("app.refresh_devices")}
              onClick={() => refreshDevicesRef.current?.()}
            >
              <FaRotateRight aria-hidden="true" />
            </button>
          )}
        </header>
        {/* Panes stay mounted: the account and device ones listen for events. */}
        <div className="panes">
          <section className="pane" hidden={pane !== "account"}>
            <AppleID
              loggedInAs={loggedInAs}
              setLoggedInAs={setLoggedInAs}
              noKeyringAvailable={noKeyringAvailable}
            />
          </section>
          <section className="pane" hidden={pane !== "game"}>
            <Game
              selectedDevice={selectedDevice}
              latestVersion={gameVersion}
              installCount={installCount}
              onInstall={() => runInstall(installGameOperation, {})}
            />
            <h2 className="section-title">{t("app.devices")}</h2>
            <Device
              selectedDevice={selectedDevice}
              setSelectedDevice={setSelectedDevice}
              registerRefresh={registerRefresh}
            />
          </section>
          <section className="pane" hidden={pane !== "apps"}>
            <div className="group">
              {otherApps.map(({ label, operation, params }) => (
                <div className="row" key={label}>
                  <div className="row-text">
                    <span>{label}</span>
                  </div>
                  <button
                    className="action-button"
                    aria-label={`${t("nbr.install")} ${label}`}
                    onClick={() => runInstall(operation, params)}
                  >
                    {t("nbr.install")}
                  </button>
                </div>
              ))}
            </div>
            <div className="group">
              <button className="row row-button" onClick={importIpa}>
                <div className="row-text">
                  <span>{t("app.import_ipa")}</span>
                </div>
                <FaChevronRight className="row-chevron" aria-hidden="true" />
              </button>
            </div>
          </section>
          <section className="pane" hidden={pane !== "tools"}>
            <div className="group">
              <button
                className="row row-button"
                onClick={() => setOpenModal("guide")}
              >
                <div className="row-text">
                  <span>{t("guide.title")}</span>
                  <span className="row-detail">{t("guide.hint")}</span>
                </div>
                <FaChevronRight className="row-chevron" aria-hidden="true" />
              </button>
            </div>
            <div className="group">
              {tools.map(({ label, shortcut, open }) => (
                <button className="row row-button" key={label} onClick={open}>
                  <div className="row-text">
                    <span>{label}</span>
                  </div>
                  <span className="shortcut" aria-hidden="true">
                    {shortcut}
                  </span>
                  <FaChevronRight className="row-chevron" aria-hidden="true" />
                </button>
              ))}
            </div>
          </section>
          <section className="pane" hidden={pane !== "settings"}>
            <Settings
              ensureSelectedDevice={ensureSelectedDevice}
              setSelectedDevice={setSelectedDevice}
              platform={platform}
              shortcutLabel={shortcutLabel}
              checkKeyring={checkKeyring}
            />
          </section>
        </div>
      </div>
      {operationState && (
        <OperationView
          operationState={operationState}
          closeMenu={() => setOperationState(null)}
          openGuide={() => {
            setOperationState(null);
            setOpenModal("guide");
          }}
        />
      )}
      <Modal
        isOpen={openModal === "certificates"}
        close={() => setOpenModal(null)}
      >
        <Certificates />
      </Modal>
      <Modal isOpen={openModal === "appids"} close={() => setOpenModal(null)}>
        <AppIds />
      </Modal>
      <Modal isOpen={openModal === "pairing"} close={() => setOpenModal(null)}>
        <Pairing />
      </Modal>
      <Modal isOpen={openModal === "guide"} close={() => setOpenModal(null)}>
        <Guide />
      </Modal>
    </main>
  );
}

export default App;
