import { formatMessage } from "@voidmix/intl/core";
import type { Locale } from "./input.js";
import type { BotAutomation } from "@kipivo/protocol/domain";

interface Messages {
  weather: string;
  ambiguous: string;
  source: string;
  inverse: string;
  reference: string;
  once: string;
  saved: string;
  failed: string;
  unavailable: string;
  empty: string;
  status: Record<BotAutomation["status"], string>;
}

export const messages: Record<Locale, Messages> = {
  "zh-CN": {
    weather: "{place}天气",
    ambiguous: "请确认要查询的地点。",
    source: "数据来源",
    inverse: "反向估算",
    reference: "参考汇率",
    once: "单次提醒",
    saved:
      "已保存单次提醒草稿。请在主窗口确认启用，确认后 {minutes, number} 分钟会在本对话发送「{message}」。请保持 Kipivo 运行并登录。",
    unavailable: "查询服务暂时不可用，请稍后重试。",
    failed: "未能保存提醒，请检查登录状态后重试。",
    empty: "这个 Bot 暂无主动任务。",
    status: {
      draft: "待确认",
      enabled: "已启用",
      paused: "已暂停",
      exhausted: "已结束",
      removed: "已移除",
    },
  },
  "zh-TW": {
    weather: "{place}天氣",
    ambiguous: "請確認要查詢的地點。",
    source: "資料來源",
    inverse: "反向估算",
    reference: "參考匯率",
    once: "單次提醒",
    saved:
      "已儲存單次提醒草稿。請在主視窗確認啟用，確認後 {minutes, number} 分鐘會在本對話傳送「{message}」。請保持 Kipivo 執行並登入。",
    unavailable: "查詢服務暫時無法使用，請稍後再試。",
    failed: "無法儲存提醒，請檢查登入狀態後再試。",
    empty: "這個 Bot 暫無排程任務。",
    status: {
      draft: "待確認",
      enabled: "已啟用",
      paused: "已暫停",
      exhausted: "已結束",
      removed: "已移除",
    },
  },
  en: {
    weather: "{place} weather",
    ambiguous: "Which place do you mean?",
    source: "Source",
    inverse: "Inverse estimate",
    reference: "reference rate",
    once: "One-time reminder",
    saved:
      "Saved a one-time reminder draft. Confirm in the main window to send “{message}” here in {minutes, plural, one {# minute} other {# minutes}}. Keep Kipivo running and signed in.",
    unavailable: "The lookup service is unavailable. Please try again later.",
    failed: "Could not save the reminder. Check your sign-in and try again.",
    empty: "This Bot has no scheduled tasks.",
    status: {
      draft: "draft",
      enabled: "enabled",
      paused: "paused",
      exhausted: "exhausted",
      removed: "removed",
    },
  },
  es: {
    weather: "Tiempo en {place}",
    ambiguous: "¿A qué lugar te refieres?",
    source: "Fuente",
    inverse: "Estimación inversa",
    reference: "tipo de cambio de referencia",
    once: "Recordatorio único",
    saved:
      "Borrador guardado. Confírmalo en la ventana principal para recibir «{message}» aquí en {minutes, plural, one {# minuto} other {# minutos}}. Mantén Kipivo abierto y la sesión iniciada.",
    unavailable: "El servicio de consulta no está disponible. Inténtalo más tarde.",
    failed: "No se guardó el recordatorio. Comprueba tu sesión.",
    empty: "Este bot no tiene tareas programadas.",
    status: {
      draft: "Pendiente de confirmación",
      enabled: "Activa",
      paused: "En pausa",
      exhausted: "Finalizada",
      removed: "Eliminada",
    },
  },
  ar: {
    weather: "الطقس في {place}",
    ambiguous: "أيّ مكان تقصد؟",
    source: "المصدر",
    inverse: "تقدير عكسي",
    reference: "سعر صرف مرجعي",
    once: "تذكير لمرة واحدة",
    saved:
      "حُفظت مسودة التذكير. أكّدها في النافذة الرئيسية لتلقّي «{message}» هنا بعد {minutes, plural, one {دقيقة واحدة} two {دقيقتين} few {# دقائق} other {# دقيقة}}. أبقِ Kipivo قيد التشغيل وسجّل الدخول.",
    unavailable: "خدمة الاستعلام غير متاحة حاليًا. يُرجى المحاولة لاحقًا.",
    failed: "تعذر حفظ التذكير. تحقّق من تسجيل الدخول.",
    empty: "لا توجد مهام مجدولة لهذا المساعد.",
    status: {
      draft: "بانتظار التأكيد",
      enabled: "مفعلة",
      paused: "متوقفة مؤقتًا",
      exhausted: "منتهية",
      removed: "محذوفة",
    },
  },
  ja: {
    weather: "{place}の天気",
    ambiguous: "どの地域ですか？",
    source: "出典",
    inverse: "逆換算の目安",
    reference: "参考為替レート",
    once: "一回限りのリマインダー",
    saved:
      "下書きを保存しました。メイン画面で有効にすると、{minutes, number} 分後にここに「{message}」を送信します。Kipivo を起動し、ログインしたままにしてください。",
    unavailable: "現在、照会サービスを利用できません。しばらくしてからもう一度お試しください。",
    failed: "保存できません。ログイン状態を確認してください。",
    empty: "このボットに予定されたタスクはありません。",
    status: {
      draft: "確認待ち",
      enabled: "有効",
      paused: "一時停止",
      exhausted: "終了",
      removed: "削除済み",
    },
  },
  ko: {
    weather: "{place} 날씨",
    ambiguous: "어느 지역인가요?",
    source: "출처",
    inverse: "역환산 추정치",
    reference: "참고 환율",
    once: "일회성 알림",
    saved:
      "알림 초안을 저장했습니다. 기본 창에서 확인하면 {minutes, number}분 후 이 대화에 ‘{message}’ 메시지를 보냅니다. Kipivo 실행 및 로그인 상태를 유지해 주세요.",
    unavailable: "조회 서비스를 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.",
    failed: "알림을 저장하지 못했습니다. 로그인 상태를 확인해 주세요.",
    empty: "이 봇에는 예약된 작업이 없습니다.",
    status: {
      draft: "확인 대기",
      enabled: "사용 중",
      paused: "일시 중지",
      exhausted: "종료",
      removed: "삭제됨",
    },
  },
};
export function translate(
  locale: Locale,
  key: "weather" | "saved",
  values: Record<string, string | number>,
) {
  return formatMessage(locale, messages[locale][key], values);
}
