import DefaultSearchDialog from "@fumadocs/base-ui/components/dialog/search-default";
import type { SharedProps } from "@fumadocs/base-ui/contexts/search";

export function StaticSearchDialog(props: SharedProps) {
  return <DefaultSearchDialog {...props} type="static" api="/search.json" />;
}
