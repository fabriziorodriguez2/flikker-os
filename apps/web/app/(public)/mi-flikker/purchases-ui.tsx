import { Check, CircleAlert, Clock, Minus } from "lucide-react";
import { stampLabel, type PurchaseStamp, type Tone } from "./purchases-model";

const TONE: Record<Tone, { box: string; icon: typeof Check }> = {
  good: { box: "bg-[#E4F4EA] text-[#14532D]", icon: Check },
  wait: { box: "bg-[#FBF0DA] text-[#6B4A05]", icon: Clock },
  off: { box: "bg-[#EFEFF3] text-[#46464F]", icon: Minus },
  warn: { box: "bg-[#FDECEA] text-[#8A1F17]", icon: CircleAlert },
};

export function StampChip({ stamp }: { stamp: PurchaseStamp }) {
  const s = stampLabel(stamp);
  const Icon = TONE[s.tone].icon;
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${TONE[s.tone].box}`}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {s.title}
    </span>
  );
}

export function StampBox({ stamp }: { stamp: PurchaseStamp }) {
  const s = stampLabel(stamp);
  const Icon = TONE[s.tone].icon;
  return (
    <div className={`flex gap-3 rounded-[14px] px-4 py-3 ${TONE[s.tone].box}`}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div>
        <p className="text-[13px] font-bold">{s.title}</p>
        {s.detail ? <p className="mt-0.5 text-[12px] leading-relaxed">{s.detail}</p> : null}
      </div>
    </div>
  );
}

export function MerchantLogo({ name, src, size = 44 }: { name: string; src: string | null | undefined; size?: number }) {
  return (
    <span className="flex shrink-0 items-center justify-center overflow-hidden rounded-[13px] bg-[#F3F3F6] text-[15px] font-bold text-[#19191F] ring-1 ring-black/[0.05]" style={{ width: size, height: size }} aria-hidden="true">
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" className="h-full w-full object-cover" />
      ) : (
        name.trim().slice(0, 1).toUpperCase()
      )}
    </span>
  );
}
