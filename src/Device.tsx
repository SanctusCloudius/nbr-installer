import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";
import { Trans, useTranslation } from "react-i18next";
import { FaCheck, FaMobileScreen } from "react-icons/fa6";
import { Modal } from "./components/Modal";
import { useError } from "./ErrorContext";
import { AppError } from "./errors";
import { ExternalLink } from "./components/ExternalLink";
import { usePlatform } from "./PlatformContext";

/** Null on systems that need no Apple driver. */
type Diagnostics = {
  service: "missing" | "stopped" | "running";
  connected: boolean;
  phoneSeen: boolean;
} | null;

const APPLE_DEVICES_APP = "https://apps.microsoft.com/detail/9np83lwlpz9k";

const problem = ({ service, connected, phoneSeen }: NonNullable<Diagnostics>) => {
  if (connected) return phoneSeen ? "not_trusted" : "not_seen";
  if (service === "missing") return "no_driver";
  return service === "stopped" ? "service_stopped" : "service_stuck";
};

export type DeviceInfo = {
  name: string;
  id: number;
  udid: string;
  connectionType: "USB" | "Network" | "Unknown";
  version: string;
};

export const Device = ({
  selectedDevice,
  setSelectedDevice,
  registerRefresh,
}: {
  selectedDevice: DeviceInfo | null;
  setSelectedDevice: (device: DeviceInfo | null) => void;
  registerRefresh?: (fn?: () => void) => void;
}) => {
  const { t } = useTranslation();
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [waitingToPair, setWaitingToPair] = useState<DeviceInfo | null>(null);
  const [showPairingModal, setShowPairingModal] = useState(false);

  const listingDevices = useRef<boolean>(false);
  const pairingRequestId = useRef<number>(0);
  const pairingModalTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { err } = useError();
  const { platform } = usePlatform();
  const [diagnostics, setDiagnostics] = useState<Diagnostics>(null);

  const diagnose = useCallback(async () => {
    try {
      setDiagnostics(await invoke<Diagnostics>("device_diagnostics"));
    } catch (e) {
      console.error("Unable to check the Apple drivers:", e);
      setDiagnostics(null);
    }
  }, []);

  const clearPairingModalTimer = useCallback(() => {
    if (pairingModalTimer.current) {
      clearTimeout(pairingModalTimer.current);
      pairingModalTimer.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearPairingModalTimer();
    };
  }, [clearPairingModalTimer]);

  const selectDevice = useCallback(
    (device: DeviceInfo | null) => {
      const requestId = ++pairingRequestId.current;
      clearPairingModalTimer();
      setShowPairingModal(false);
      setWaitingToPair(device);

      if (device) {
        pairingModalTimer.current = setTimeout(() => {
          if (pairingRequestId.current === requestId) {
            setShowPairingModal(true);
          }
        }, 100);
      }

      invoke("set_selected_device", { device })
        .then(() => {
          if (pairingRequestId.current !== requestId) {
            return;
          }
          clearPairingModalTimer();
          setShowPairingModal(false);
          setWaitingToPair(null);
          setSelectedDevice(device);
        })
        .catch((e) => {
          if (pairingRequestId.current !== requestId) {
            return;
          }

          const message = String((e.message ?? e) ?? "Unknown error");
          if (message !== "Pairing cancelled") {
            toast.error(err(t("device.failed_select"), e));
          }
          clearPairingModalTimer();
          setShowPairingModal(false);
          setWaitingToPair(null);
        });
    },
    [clearPairingModalTimer, setSelectedDevice, t],
  );

  const loadDevices = useCallback(async () => {
    if (listingDevices.current) return;
    const promise = new Promise<number>(async (resolve, reject) => {
      listingDevices.current = true;
      try {
        const results = await invoke<
          Array<{ Ok: DeviceInfo } | { Err: AppError }>
        >("list_devices");

        const devices: DeviceInfo[] = [];
        for (const result of results) {
          if ("Ok" in result) {
            devices.push(result.Ok);
          } else if ("Err" in result) {
            toast.error(err(t("device.unable_load_devices_prefix"), result.Err));
          }
        }

        setDevices(devices);
        if (devices.length === 0) {
          await diagnose();
        } else {
          setDiagnostics(null);
        }
        if (selectedDevice) {
          const stillAvailable = devices.find(
            (d) => d.id === selectedDevice.id,
          );
          if (!stillAvailable) {
            selectDevice(null);
          }
        }
        if (devices.length > 0) {
          const devicesWithPairing = await Promise.all(
            devices.map(async (device) => {
              const hasPairing = await invoke<boolean>("has_stored_rppairing", {
                device,
              });
              return hasPairing ? device : null;
            }),
          )
            .catch(() => [])
            .then((results) =>
              results.filter((d): d is DeviceInfo => d !== null),
            );
          if (devicesWithPairing.length > 0) {
            selectDevice(devicesWithPairing[0]);
          }
        }
        listingDevices.current = false;
        resolve(devices.length);
      } catch (e) {
        setDevices([]);
        await diagnose();
        selectDevice(null);
        listingDevices.current = false;
        reject(e);
      }
    });

    toast.promise(promise, {
      loading: t("device.loading_devices"),
      success: (count) => {
        if (count === 0) {
          return t("device.no_devices_found");
        }
        return count > 1 ? t("device.found_devices") : t("device.found_device");
      },
      error: (e) =>
        // On Windows, the device list explains this one.
        platform === "windows" && e.type === "usbmuxd"
          ? t("device.no_devices_found")
          : err(t("device.unable_load_devices_prefix"), e),
    });
  }, [setDevices, selectDevice, diagnose, platform, t]);
  useEffect(() => {
    loadDevices();
  }, [loadDevices]);

  useEffect(() => {
    registerRefresh?.(loadDevices);
    return () => registerRefresh?.(undefined);
  }, [registerRefresh, loadDevices]);

  return (
    <>
      <Modal
        isOpen={showPairingModal && waitingToPair !== null}
        close={() => {
          pairingRequestId.current += 1;
          clearPairingModalTimer();
          setShowPairingModal(false);
          invoke("cancel_pairing").catch(() => { });
          setWaitingToPair(null);
        }}
      >
        <div className="pairing-modal-content">
          <div className="spinner" />
          <h2>
            {t("device.pairing_in_progress_header", {
              device: waitingToPair?.name ?? "Unknown Device",
            })}
          </h2>
          <p>{t("device.pairing_in_progress_hint")}</p>
          <button
            onClick={async () => {
              pairingRequestId.current += 1;
              clearPairingModalTimer();
              setShowPairingModal(false);
              await invoke("cancel_pairing");
              setWaitingToPair(null);
            }}
          >
            {t("device.pairing_cancel")}
          </button>
        </div>
      </Modal>
      <div className="group">
        {devices.length === 0 && (
          <div className="row">
            <FaMobileScreen className="row-icon muted" aria-hidden="true" />
            <div className="row-text">
              <span>{t("device.no_devices_found_period")}</span>
              <span className="row-detail">
                {diagnostics ? (
                  <Trans
                    i18nKey={`diagnostics.${problem(diagnostics)}`}
                    components={{
                      store: <ExternalLink url={APPLE_DEVICES_APP} />,
                    }}
                  />
                ) : (
                  t("nbr.connect_hint")
                )}
              </span>
            </div>
          </div>
        )}
        {devices.map((device) => {
          const isActive = selectedDevice?.id === device.id;
          return (
            <button
              key={device.id}
              className="row row-button"
              aria-pressed={isActive}
              onClick={() => selectDevice(device)}
              disabled={waitingToPair !== null}
            >
              <FaMobileScreen className="row-icon" aria-hidden="true" />
              <div className="row-text">
                <span>{device.name}</span>
                <span className="row-detail">
                  iOS {device.version} · {device.connectionType}
                </span>
              </div>
              {isActive && (
                <FaCheck
                  className="row-check"
                  aria-label={t("device.selected")}
                />
              )}
            </button>
          );
        })}
      </div>
    </>
  );
};
