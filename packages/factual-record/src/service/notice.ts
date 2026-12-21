/**
 * Mandatory disclosure shown before enabling complete_record (mode ②).
 * All three statements must be presented to the user; switching to mode ②
 * requires acknowledging this exact notice version (SH-013 E4 plan §5.1).
 */

export const COMPLETE_RECORD_NOTICE_VERSION = 'complete_record_notice_v1' as const;

export interface CompleteRecordNotice {
  readonly noticeVersion: typeof COMPLETE_RECORD_NOTICE_VERSION;
  readonly statements: readonly string[];
}

export const COMPLETE_RECORD_NOTICE: CompleteRecordNotice = Object.freeze({
  noticeVersion: COMPLETE_RECORD_NOTICE_VERSION,
  statements: Object.freeze([
    '开启后将不再保证真实遗忘。',
    '完整对话将以密文保存。',
    '人格可经读取闸门读到这些完整记录。',
  ]),
});
