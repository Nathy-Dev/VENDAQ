import type { ReactNode } from "react";
import { FileText, ImageIcon, MapPin, Mic, Video } from "lucide-react";
import styles from "./FoundationWorkspace.module.css";

// Media types get a compact glyph in chat-list previews instead of a bare
// text label, matching how messaging apps signal photos, voice notes, etc.
export function previewIcon(type: string | null): ReactNode {
  if (type === "image") return <ImageIcon className={styles.previewIcon} size={13} aria-hidden="true" />;
  if (type === "audio") return <Mic className={styles.previewIcon} size={13} aria-hidden="true" />;
  if (type === "video") return <Video className={styles.previewIcon} size={13} aria-hidden="true" />;
  if (type === "document") return <FileText className={styles.previewIcon} size={13} aria-hidden="true" />;
  if (type === "location") return <MapPin className={styles.previewIcon} size={13} aria-hidden="true" />;
  return null;
}
