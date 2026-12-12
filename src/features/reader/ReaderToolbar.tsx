import {
  ArrowLeft,
  BookOpen,
  BookmarkPlus,
  ChevronLeft,
  ChevronRight,
  Maximize,
  MessageSquareText,
  Minus,
  PanelLeft,
  PanelRight,
  Plus,
  RotateCw,
  Scan,
  Search,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { Progress, ReadingMode, ZoomMode } from "../../shared/library-api";

function Tool({
  icon: Icon,
  label,
  action,
  disabled,
  pressed,
  id,
}: {
  icon: LucideIcon;
  label: string;
  action: () => void;
  disabled?: boolean | undefined;
  pressed?: boolean | undefined;
  id?: string;
}) {
  return (
    <button
      type="button"
      id={id}
      className="icon-button"
      title={label}
      aria-label={label}
      onClick={action}
      disabled={disabled}
      aria-pressed={pressed}
    >
      <Icon size={18} />
    </button>
  );
}

interface ToolbarProps {
  progress: Progress;
  count: number;
  back: () => void;
  goTo: (page: number) => void;
  zoom: (mode: ZoomMode, value?: number) => void;
  mode: (mode: ReadingMode) => void;
  rotate: () => void;
  bookmark: () => void;
  find: () => void;
  dictionary: () => void;
  toggleLeft: () => void;
  toggleRight: () => void;
  focus: () => void;
  companion: () => void;
  chatting: boolean;
  left: boolean;
  right: boolean;
  focused: boolean;
  ready: boolean;
  presentation?: "original" | "bilingual" | undefined;
  present: (value: "original" | "bilingual") => void;
}

export function ReaderToolbar(props: ToolbarProps) {
  const { progress, count, ready } = props;
  const percent = Math.round(progress.scale * 100);
  return (
    <div className="reader-toolbar">
      <a
        href="#library"
        className="reader-back"
        onClick={(event) => {
          event.preventDefault();
          props.back();
        }}
      >
        <ArrowLeft size={18} />
        返回书架
      </a>
      <Tool
        icon={PanelLeft}
        label="切换左侧导航"
        action={props.toggleLeft}
        pressed={props.left}
      />
      <div className="reader-tool-group">
        <Tool
          icon={ChevronLeft}
          label="上一页"
          disabled={!ready || progress.page <= 1}
          action={() => props.goTo(progress.page - 1)}
        />
        <form
          onSubmit={(event) => {
            event.preventDefault();
            props.goTo(Number(new FormData(event.currentTarget).get("page")));
          }}
        >
          <input
            className="field page-input"
            name="page"
            aria-label="页码"
            type="number"
            min="1"
            max={count}
            key={progress.page}
            defaultValue={progress.page}
            disabled={!ready}
          />
        </form>
        <span className="page-count">/ {count}</span>
        <Tool
          icon={ChevronRight}
          label="下一页"
          disabled={!ready || progress.page >= count}
          action={() => props.goTo(progress.page + 1)}
        />
      </div>
      <div className="reader-tool-group">
        <Tool
          icon={Minus}
          label="缩小"
          disabled={!ready}
          action={() => props.zoom("custom", progress.scale / 1.2)}
        />
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const value = Number(new FormData(event.currentTarget).get("zoom"));
            if (value > 0) props.zoom("custom", value / 100);
          }}
        >
          <label className="zoom-field">
            <input
              className="field"
              aria-label="缩放百分比"
              name="zoom"
              type="number"
              min="25"
              max="500"
              key={percent}
              defaultValue={percent}
              disabled={!ready}
            />
            %
          </label>
        </form>
        <Tool
          icon={Plus}
          label="放大"
          disabled={!ready}
          action={() => props.zoom("custom", progress.scale * 1.2)}
        />
        <select
          className="field fit-select"
          aria-label="页面适应方式"
          value={progress.zoomMode}
          disabled={!ready}
          onChange={(event) => props.zoom(event.target.value as ZoomMode)}
        >
          <option value="custom">自定义</option>
          <option value="page-width">适应宽度</option>
          <option value="page-fit">适应页面</option>
        </select>
      </div>
      <select
        className="field"
        aria-label="阅读模式"
        value={progress.readingMode}
        disabled={!ready}
        onChange={(event) => props.mode(event.target.value as ReadingMode)}
      >
        <option value="continuous">连续滚动</option>
        <option value="single">单页阅读</option>
      </select>
      {props.presentation && (
        <select
          className="field"
          value={props.presentation}
          aria-label="译文显示方式"
          disabled={!ready}
          onChange={(event) =>
            props.present(
              event.target.value === "bilingual" ? "bilingual" : "original",
            )
          }
        >
          <option value="original">原文阅读</option>
          <option value="bilingual">中英对照</option>
        </select>
      )}
      <div className="reader-tool-group reader-extra">
        <Tool
          icon={RotateCw}
          label="顺时针旋转"
          disabled={!ready}
          action={props.rotate}
        />
        <Tool
          icon={Search}
          label="搜索全文"
          disabled={!ready}
          action={props.find}
        />
        <Tool
          id="reader-dictionary"
          icon={BookOpen}
          label="查词典"
          action={props.dictionary}
          disabled={!ready}
        />
        <Tool
          icon={BookmarkPlus}
          label="添加书签"
          disabled={!ready}
          action={props.bookmark}
        />
        <Tool
          icon={props.focused ? Scan : Maximize}
          label="专注阅读"
          action={props.focus}
          pressed={props.focused}
        />
        {props.presentation === "original" && (
          <Tool
            icon={PanelRight}
            label="句子翻译"
            action={props.toggleRight}
            pressed={props.right}
          />
        )}
        <Tool
          icon={MessageSquareText}
          label="AI 伴读"
          action={props.companion}
          disabled={!ready}
          pressed={props.chatting}
        />
      </div>
    </div>
  );
}
