// 우리 반 월드컵 — 학생 화면 '바로 찍기'(#27): 화면 안 카메라
// 크롬북의 크롬은 <input capture>를 무시하고 파일 창만 열 수 있어서, 카메라를 직접 띄움(getUserMedia)

import { fitSize } from './image.mjs';

export const FACING = Object.freeze({ BACK: 'environment', FRONT: 'user' });

/** 찍은 사진의 긴 변 최대(어차피 보낼 때 1280px로 줄이지만, 나중에 모서리를 맞춰 펼 때 쓸 여유) */
export const SHOT_MAX_SIDE = 2560;

/** 카메라 요청 조건: 원하는 쪽(뒤/앞)이 없으면 있는 카메라로(ideal), 되도록 큰 화면 */
export function cameraConstraints(facing = FACING.BACK) {
  return {
    audio: false,
    video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1440 } },
  };
}

/** 카메라 바꾸기: 뒤 ↔ 앞 */
export function nextFacing(facing) {
  return facing === FACING.BACK ? FACING.FRONT : FACING.BACK;
}

/**
 * 카메라를 못 켰을 때 학생에게 보여 줄 안내
 * @param {Error|null} err getUserMedia가 낸 오류
 * @param {{ secure?: boolean, supported?: boolean }} env https 주소인지, 브라우저가 카메라를 지원하는지
 */
export function cameraError(err, { secure = true, supported = true } = {}) {
  if (!secure) return '카메라는 보안 연결(https) 주소에서만 쓸 수 있어요. 🖼 사진첩에서 골라 주세요.';
  if (!supported) return '이 기기(브라우저)에서는 바로 찍기를 쓸 수 없어요. 🖼 사진첩에서 골라 주세요.';
  switch (err?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return '카메라 사용이 허락되지 않았어요. 주소창 왼쪽 자물쇠(🔒)를 눌러 카메라를 "허용"으로 바꾸거나, 🖼 사진첩에서 골라 주세요.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return '이 기기에서 카메라를 찾지 못했어요. 🖼 사진첩에서 골라 주세요.';
    case 'NotReadableError':
    case 'AbortError':
      return '카메라를 다른 앱이 쓰고 있어요. 화상 수업 같은 다른 앱을 닫고 다시 눌러 주세요.';
    default:
      return '카메라를 켜지 못했어요. 다시 눌러 보거나 🖼 사진첩에서 골라 주세요.';
  }
}

/** 찍을 사진 크기(비율 그대로, 긴 변 SHOT_MAX_SIDE 이하) */
export function shotSize(videoWidth, videoHeight) {
  return fitSize(videoWidth, videoHeight, SHOT_MAX_SIDE);
}

/**
 * 비디오의 지금 장면을 그대로 그림.
 * 좌우를 뒤집지 않음 → 앞쪽 카메라로 찍어도 종이의 글씨가 거울처럼 뒤집히지 않음
 * (미리보기도 뒤집지 않아서, 찍기 전에 보이는 모습과 보내는 사진이 같음)
 */
export function drawFrame(ctx, video, width, height) {
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(video, 0, 0, width, height);
}

/** 카메라 끄기(불이 꺼지도록 모든 트랙 정지) */
export function stopStream(stream) {
  for (const t of stream?.getTracks?.() ?? []) t.stop();
}
