import { useEffect, useState } from "react";
import { Icon } from "../components";
import { fetchPhoto } from "../lib/api";

/**
 * Photos need the hospital Bearer token, and a JWT must never be put in an
 * <img src> URL. Fetch the bytes and hand the element a short-lived blob URL.
 */
export default function AuthorizedPhoto({ token, requestId, photoRef, alt }) {
  const [url, setUrl] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!photoRef) {
      setUrl(null);
      setFailed(false);
      return undefined;
    }

    let active = true;
    let objectUrl = null;
    const controller = new AbortController();
    setFailed(false);

    fetchPhoto(token, requestId, controller.signal)
      .then((created) => {
        if (!active) {
          if (created) URL.revokeObjectURL(created);
          return;
        }
        if (!created) {
          setFailed(true);
          return;
        }
        objectUrl = created;
        setUrl(created);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [token, requestId, photoRef]);

  if (failed) {
    return (
      <span className="offer__photo-missing" title="Photo unavailable">
        <Icon name="camera" size={22} />
      </span>
    );
  }

  if (!url) {
    return (
      <span className="offer__photo-missing">
        <span className="spinner" aria-label="Loading photo" />
      </span>
    );
  }

  return (
    <img
      src={url}
      alt={alt ?? "Hospital slip photo"}
      style={{ width: "100%", height: "100%", objectFit: "cover" }}
    />
  );
}
