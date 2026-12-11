/**
 * 应用配置与全局常量
 */

export const TOP_LOAD_THRESHOLD = 60;
export const ORIGINAL_FETCH_TIMEOUT = 5000;
// 缩略图上限边长（列表秒开与清晰度的折中，需与 createThumbnailBlob 保持一致）
export const THUMBNAIL_MAX_EDGE = 1920;
export const LARGE_IMAGE_THRESHOLD_BYTES = 3 * 1024 * 1024; // 3MB
export const HD_COMPRESS_MAX_EDGE = 3840;

export const STORAGE_KEYS = {
  CLIENT_ID: 'web-clipboard-client-id',
  PASSWORD: 'web-clipboard-password',
  USER_ID: 'web-clipboard-user-id',
  MESSAGE_FILTERS: 'web-clipboard-message-filters',
  DURATION_LIMIT: 'web-clipboard-limit-duration',
  LOGIN_TIMESTAMP: 'web-clipboard-login-timestamp',
  SESSION_MINUTES: 'web-clipboard-session-minutes',
  ACTIVE_TAB: 'web-clipboard-active-tab'
};
