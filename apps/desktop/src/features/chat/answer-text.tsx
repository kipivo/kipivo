import { lazy, Suspense, memo, Component, type ReactNode } from "react";
const MarkdownBody = lazy(() => import("./markdown-body"));
class TextFallback extends Component<
  { children: ReactNode; plain: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.plain : this.props.children;
  }
}
export const AnswerText = memo(function AnswerText({ text }: { text: string }) {
  const plain = <p className="whitespace-pre-wrap wrap-anywhere">{text}</p>;
  return (
    <div className="my-2 text-sm leading-6 wrap-anywhere">
      <TextFallback plain={plain}>
        <Suspense fallback={plain}>
          <MarkdownBody text={text} />
        </Suspense>
      </TextFallback>
    </div>
  );
});
