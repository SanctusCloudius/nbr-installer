import "./Guide.css";
import { Trans, useTranslation } from "react-i18next";
import { ExternalLink } from "../components/ExternalLink";
import { usePlatform } from "../PlatformContext";

const GAME_PAGE = "https://cdn.nbrevival.uk/client/beta/";
const ALTSTORE_GUIDE = "https://faq.altstore.io/altstore-classic/";

export const Guide = () => {
  const { t } = useTranslation();
  const { platform } = usePlatform();

  const altStoreUrl =
    ALTSTORE_GUIDE +
    (platform === "mac"
      ? "how-to-install-altstore-macos"
      : "how-to-install-altstore-windows");

  const steps = (key: string) =>
    t(key, { returnObjects: true, defaultValue: [] }) as string[];

  return (
    <div className="guide">
      <h2>{t("guide.title")}</h2>
      {(["developer_mode", "trust", "altstore"] as const).map(
        (section, index) => (
          <section key={section}>
            <h3>
              <span className="guide-number" aria-hidden="true">
                {index + 1}
              </span>
              {t(`guide.${section}.title`)}
            </h3>
            <p className="settings-hint">{t(`guide.${section}.why`)}</p>
            <ol>
              {steps(`guide.${section}.steps`).map((step) => (
                <li key={step}>
                  <Trans
                    defaults={step}
                    components={{
                      altstore: <ExternalLink url={altStoreUrl} />,
                      game: <ExternalLink url={GAME_PAGE} />,
                    }}
                  />
                </li>
              ))}
            </ol>
          </section>
        ),
      )}
    </div>
  );
};
