import { useEffect, useRef, useState } from "react";
import { io } from "socket.io-client";

/**
 * One socket per role. The token goes in the Socket.io handshake (never the
 * URL). Every event is handed to the latest `handlers` object without
 * reconnecting when React re-renders.
 */
export function useSocket({ token, handlers, enabled = true }) {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  const [status, setStatus] = useState("idle");
  const [error, setError] = useState(null);
  const socketRef = useRef(null);

  useEffect(() => {
    if (!enabled || !token) {
      setStatus("idle");
      return undefined;
    }

    setStatus("connecting");
    setError(null);

    const socket = io({
      auth: { token },
      autoConnect: true,
      reconnection: true,
      reconnectionDelay: 800,
      reconnectionDelayMax: 5_000,
    });
    socketRef.current = socket;

    socket.on("connect", () => setStatus("live"));
    socket.on("disconnect", () => setStatus("offline"));
    socket.on("connect_error", (failure) => {
      setStatus("offline");
      setError(failure?.data?.code ?? "NETWORK");
    });
    socket.onAny((event, payload) => {
      if (event === "auth:expired") {
        setError("AUTH_EXPIRED");
      }
      handlersRef.current?.[event]?.(payload);
    });

    return () => {
      socketRef.current = null;
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [token, enabled]);

  return { status, error, socket: socketRef.current };
}
