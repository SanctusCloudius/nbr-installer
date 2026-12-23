import { openUrl } from "@tauri-apps/plugin-opener";

export const ExternalLink = ({
  url,
  children,
}: {
  url: string;
  children?: React.ReactNode;
}) => (
  <span
    role="link"
    tabIndex={0}
    className="error-link"
    onClick={() => openUrl(url)}
    onKeyDown={(event) => event.key === "Enter" && openUrl(url)}
  >
    {children}
  </span>
);
