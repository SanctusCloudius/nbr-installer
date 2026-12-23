import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import { useStore } from "../StoreContext";
import { dateLocale } from "../i18next";
import { useError } from "../ErrorContext";
import { AppError } from "../errors";

/** The switch for the notification shown before the game expires. */
export const ReminderRow = ({ expiresAt }: { expiresAt: number | null }) => {
  const { t, i18n } = useTranslation();
  const { err } = useError();
  const [enabled, setEnabled] = useState(false);
  const [, setTexts] = useStore<Record<string, string> | null>(
    "reminderTexts",
    null,
  );

  useEffect(() => {
    invoke<boolean>("reminder_enabled")
      .then(setEnabled)
      .catch((e) => console.error("Unable to read the reminder state:", e));
  }, []);

  // The reminder runs without a window, so it cannot translate by itself.
  useEffect(() => {
    if (expiresAt === null) return;
    const date = new Date(expiresAt).toLocaleString(dateLocale(i18n.language), {
      weekday: "long",
      day: "numeric",
      month: "long",
      hour: "2-digit",
      minute: "2-digit",
    });
    setTexts({
      soonTitle: t("reminder.soon_title"),
      soonBody: t("reminder.soon_body", { date }),
      expiredTitle: t("reminder.expired_title"),
      expiredBody: t("reminder.expired_body"),
    });
    // `setTexts` changes whenever the texts are stored.
  }, [expiresAt, i18n.language, t]);

  const toggle = async (wanted: boolean) => {
    try {
      if (await invoke<boolean>("set_reminder", { enabled: wanted })) {
        setEnabled(wanted);
      } else {
        toast.warning(t("reminder.move_app"));
      }
    } catch (e) {
      toast.error(err(t("reminder.failed"), e as AppError));
    }
  };

  return (
    <div className="group">
      <label className="row settings-label">
        <div className="row-text">
          <span>{t("reminder.label")}</span>
          <span className="row-detail">{t("reminder.hint")}</span>
        </div>
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => toggle(e.target.checked)}
        />
      </label>
    </div>
  );
};
