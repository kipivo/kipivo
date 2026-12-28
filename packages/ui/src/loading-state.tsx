import { cn } from "@voidmix/ui";
import { Loading, Skeleton } from "@voidmix/ui/components/skeleton";
import { Spinner } from "@voidmix/ui/components/spinner";

export interface LoadingRowsProps {
  label: string;
  rows?: number;
  withIcon?: boolean;
  withAction?: boolean;
  className?: string;
}

export function LoadingRows({
  label,
  rows = 3,
  withIcon = true,
  withAction = true,
  className,
}: LoadingRowsProps) {
  return (
    <Loading label={label} className={cn("divide-y divide-line", className)}>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center justify-between gap-4 py-4">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            {withIcon && <Skeleton width={36} height={36} radius={12} />}
            <div className="grid flex-1 gap-2">
              <Skeleton width={index % 2 === 0 ? "9rem" : "11rem"} height={14} radius={6} />
              <Skeleton width={index % 2 === 0 ? "13rem" : "10rem"} height={12} radius={6} />
            </div>
          </div>
          {withAction && <Skeleton width={56} height={28} radius={8} />}
        </div>
      ))}
    </Loading>
  );
}

export interface LoadingFormProps {
  label: string;
  fields?: number;
  withTextarea?: boolean;
  className?: string;
}

export function LoadingForm({
  label,
  fields = 4,
  withTextarea = true,
  className,
}: LoadingFormProps) {
  return (
    <Loading label={label} className={cn("grid gap-4", className)}>
      <Skeleton width="78%" height={14} radius={6} />
      <div className="grid gap-3 sm:grid-cols-2">
        {Array.from({ length: fields }, (_, index) => (
          <div key={index} className="grid gap-1.5">
            <Skeleton width="5.5rem" height={12} radius={4} />
            <Skeleton width="100%" height={38} radius={12} />
          </div>
        ))}
      </div>
      {withTextarea && (
        <div className="grid gap-1.5">
          <Skeleton width="7rem" height={12} radius={4} />
          <Skeleton width="100%" height={84} radius={12} />
        </div>
      )}
    </Loading>
  );
}

export interface LoadingSpinnerRowProps {
  label: string;
  size?: number;
  className?: string;
}

export function LoadingSpinnerRow({ label, size = 16, className }: LoadingSpinnerRowProps) {
  return (
    <div
      role="status"
      aria-busy="true"
      className={cn(
        "inline-flex items-center justify-center gap-2.5 text-sm text-secondary",
        className,
      )}
    >
      <Spinner size={size} />
      <span>{label}</span>
    </div>
  );
}
