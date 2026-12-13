"use client";

import { useEffect } from "react";

const SCAN_INTERVAL = 125;
const READ_RESET = 700;
const MAX_FRAME_SIZE = 640;

export function CheckinCamera() {
  useEffect(() => {
    const button = document.querySelector<HTMLButtonElement>("#scan-camera-toggle");
    const video = document.querySelector<HTMLVideoElement>("#scan-camera-video");
    const status = document.querySelector<HTMLElement>("#scan-camera-status");
    const form = document.querySelector<HTMLFormElement>("#scan-form");
    const point = document.querySelector<HTMLSelectElement>("#scan-point");
    const settings = document.querySelector<HTMLDetailsElement>("#scan-settings");
    if (!button || !video || !status || !form || !point) return;

    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return;

    let attempt = 0;
    let stream: MediaStream | null = null;
    let frame = 0;
    let running = false;

    function stop(message = "") {
      attempt += 1;
      running = false;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
      stream = null;
      video!.srcObject = null;
      video!.hidden = true;
      button!.textContent = "카메라로 스캔";
      button!.setAttribute("aria-expanded", "false");
      status!.textContent = message;
    }

    async function toggle() {
      if (running) {
        stop();
        return;
      }
      if (!point!.value) {
        status!.textContent = "담당 세션·장소를 먼저 선택하세요.";
        point!.focus();
        return;
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        status!.textContent = "이 브라우저에서 카메라를 열 수 없습니다. 스마트폰 기본 카메라로 QR을 열어 기록할 수 있습니다.";
        return;
      }

      const ticket = ++attempt;
      running = true;
      button!.textContent = "카메라 닫기";
      status!.textContent = "후면 카메라를 여는 중입니다.";

      try {
        const media = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 } },
        });
        if (ticket !== attempt) {
          media.getTracks().forEach((track) => track.stop());
          return;
        }

        stream = media;
        media.getVideoTracks()[0]?.addEventListener("ended", () => {
          if (ticket === attempt) stop("카메라 연결이 종료되었습니다. 다시 열어 주세요.");
        }, { once: true });
        const { default: decode } = await import("jsqr");
        if (ticket !== attempt) return;
        video!.srcObject = stream;
        video!.hidden = false;
        await video!.play();
        if (ticket !== attempt) return;

        button!.setAttribute("aria-expanded", "true");
        status!.textContent = "참가자의 개인 QR을 카메라에 보여 주세요.";
        let previous = "";
        let lastSeen = 0;
        let nextRead = 0;

        function read(now: number) {
          if (ticket !== attempt) return;
          frame = requestAnimationFrame(read);
          if (now < nextRead || !video!.videoWidth || video!.readyState < 2) return;
          nextRead = now + SCAN_INTERVAL;
          const ratio = Math.min(1, MAX_FRAME_SIZE / Math.max(video!.videoWidth, video!.videoHeight));
          const width = Math.round(video!.videoWidth * ratio);
          const height = Math.round(video!.videoHeight * ratio);
          if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
          }
          context!.drawImage(video!, 0, 0, width, height);
          const { data } = context!.getImageData(0, 0, width, height);
          const qr = decode(data, width, height, { inversionAttempts: "dontInvert" });
          if (!qr) {
            if (now - lastSeen > READ_RESET) previous = "";
            return;
          }
          lastSeen = now;
          if (qr.data === previous) return;
          previous = qr.data;
          form!.dispatchEvent(new CustomEvent("checkin-camera-read", { detail: qr.data }));
        }

        frame = requestAnimationFrame(read);
      } catch (error) {
        if (ticket !== attempt) return;
        const denied = error instanceof DOMException && error.name === "NotAllowedError";
        stop(denied
          ? "브라우저에서 카메라 사용을 허용한 뒤 다시 열어 주세요."
          : "카메라를 열지 못했습니다. 스마트폰 기본 카메라로 QR을 열어 기록할 수 있습니다.");
      }
    }

    const changePoint = () => stop();
    const openSettings = () => { if (settings?.open) stop(); };
    const hide = () => { if (document.hidden) stop(); };
    button.addEventListener("click", toggle);
    point.addEventListener("change", changePoint);
    settings?.addEventListener("toggle", openSettings);
    window.addEventListener("pagehide", changePoint);
    document.addEventListener("visibilitychange", hide);
    return () => {
      stop();
      button.removeEventListener("click", toggle);
      point.removeEventListener("change", changePoint);
      settings?.removeEventListener("toggle", openSettings);
      window.removeEventListener("pagehide", changePoint);
      document.removeEventListener("visibilitychange", hide);
    };
  }, []);

  return null;
}
