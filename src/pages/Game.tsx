import "./Game.css";
import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { FaClock } from "react-icons/fa6";
import { DeviceInfo } from "../Device";
import { useStore } from "../StoreContext";
import { dateLocale } from "../i18next";
import { ReminderRow } from "../components/ReminderRow";

type InstalledGame = {
  version: string | null;
  signedAt: number | null;
  expiresAt: number | null;
};

/** The last check, kept so the expiry still shows with the iPhone unplugged. */
type LastCheck = InstalledGame & { udid: string; deviceName: string };

const DAY = 24 * 60 * 60 * 1000;

/** Calendar days, so a game signed on the 20th for 7 days has 5 left on the 22nd. */
const daysUntil = (time: number, now: number) => {
  const midnight = (value: number) => new Date(value).setHours(0, 0, 0, 0);
  return Math.round((midnight(time) - midnight(now)) / DAY);
};

/** The file name says "3.00.204" where the installed app says "3.0.204". */
const sameVersion = (a: string, b: string) => {
  const normalize = (version: string) => version.split(".").map(Number).join();
  return normalize(a) === normalize(b);
};

export const Game = ({
  selectedDevice,
  latestVersion,
  installCount,
  onInstall,
}: {
  selectedDevice: DeviceInfo | null;
  latestVersion: string | null;
  /** Changes after each install, to check the iPhone again. */
  installCount: number;
  onInstall: () => void;
}) => {
  const { t, i18n } = useTranslation();
  const [lastCheck, setLastCheck] = useStore<LastCheck | null>(
    "lastGameCheck",
    null,
  );
  const [status, setStatus] = useState<"idle" | "checking" | "failed">("idle");
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const check = useCallback(
    async (device: DeviceInfo, isCurrent: () => boolean) => {
      setStatus("checking");
      try {
        const game = await invoke<InstalledGame | null>("installed_game");
        if (!isCurrent()) return;
        setLastCheck(
          game && { ...game, udid: device.udid, deviceName: device.name },
        );
        setNow(Date.now());
        setStatus("idle");
      } catch (e) {
        if (!isCurrent()) return;
        console.error("Unable to check the installed game:", e);
        setStatus("failed");
      }
    },
    [setLastCheck],
  );

  useEffect(() => {
    if (!selectedDevice) {
      setStatus("idle");
      return;
    }
    let current = true;
    check(selectedDevice, () => current);
    return () => {
      current = false;
    };
    // `check` changes whenever its result is stored, which must not rerun it.
  }, [selectedDevice, installCount]);

  // Never show another iPhone's game as if it were on the selected one.
  const game =
    lastCheck && (!selectedDevice || lastCheck.udid === selectedDevice.udid)
      ? lastCheck
      : null;

  const expiresAt = game?.expiresAt ?? null;
  const days = expiresAt === null ? null : daysUntil(expiresAt, now);
  const expired = expiresAt !== null && expiresAt <= now;
  const free =
    !!game?.signedAt && !!expiresAt && expiresAt - game.signedAt < 8 * DAY;

  /** Share of the signature's life that is left, from 0 to 1. */
  const remaining =
    game?.signedAt && expiresAt
      ? Math.min(
          1,
          Math.max(0, (expiresAt - now) / (expiresAt - game.signedAt)),
        )
      : null;

  const title = () => {
    if (expired) return t("nbr.expired");
    if (days === null) return t("nbr.expiry_unknown");
    if (days === 0) return t("nbr.expires_today");
    return t("nbr.expires", { count: days });
  };

  const tone = () => {
    if (days === null) return "";
    if (expired || days <= 1) return "urgent";
    return days <= 2 ? "soon" : "good";
  };

  const details = [
    game?.signedAt &&
      t(free ? "nbr.signed_free" : "nbr.signed_paid", {
        date: new Date(game.signedAt).toLocaleDateString(dateLocale(i18n.language), {
          day: "numeric",
          month: "long",
        }),
      }),
    game && !selectedDevice && t("nbr.last_seen", { device: game.deviceName }),
  ].filter(Boolean);

  const outdated =
    !!game?.version &&
    !!latestVersion &&
    !sameVersion(game.version, latestVersion);

  const gameDetail = () => {
    if (game?.version) {
      return t("nbr.installed_version", { version: game.version });
    }
    if (status === "checking") return t("nbr.checking");
    if (status === "failed") return t("nbr.check_failed");
    if (selectedDevice && !game) return t("nbr.not_installed");
    return null;
  };

  return (
    <>
      {game && (
        <div className="group expiry-card">
          <FaClock className={`expiry-icon ${tone()}`} aria-hidden="true" />
          <div className="row-text">
            <span className="expiry-title">{title()}</span>
            {details.length > 0 && (
              <span className="row-detail">{details.join(" · ")}</span>
            )}
            {remaining !== null && (
              <div className="expiry-gauge" aria-hidden="true">
                <div style={{ width: `${remaining * 100}%` }} />
              </div>
            )}
          </div>
          <button className="action-button primary" onClick={onInstall}>
            {t(free || days === null ? "nbr.extend" : "nbr.extend_paid")}
          </button>
        </div>
      )}
      {game && <ReminderRow expiresAt={expiresAt} />}
      <div className="group">
        <div className="row">
          <img src="/nbr-logo.png" alt="" className="row-logo" />
          <div className="row-text">
            <span>Naruto Blazing Revival</span>
            {gameDetail() && <span className="row-detail">{gameDetail()}</span>}
            {latestVersion && (!game || outdated) && (
              <span className="row-detail">
                {t("nbr.latest_version", { version: latestVersion })}
              </span>
            )}
          </div>
          {(!game || outdated) && (
            <button className="action-button primary" onClick={onInstall}>
              {t(outdated ? "nbr.update_game" : "nbr.install_game")}
            </button>
          )}
        </div>
      </div>
      <p className="settings-hint game-hint">{t("nbr.install_hint")}</p>
    </>
  );
};
