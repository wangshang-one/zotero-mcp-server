import { BridgeError } from './gateway-error.sys.mjs';
import type { LibraryItem } from './library-read-contract.sys.mjs';
import type { OperationResult } from './note-mutation.sys.mjs';
import type { NativeNotebook } from './notebook-native.sys.mjs';

const pluginID = 'zotero-mcp-server@wangshang-one';
const locale = 'zotero-mcp-local.ftl';
type MenuContext = {
  items: any[];
  setVisible(visible: boolean): void;
  setEnabled(enabled: boolean): void;
  menuElem: Element;
};

export function registerNotebookUI(
  zotero: any,
  notebook: NativeNotebook,
  markReviewed: (
    parent: LibraryItem,
    note: LibraryItem,
  ) => Promise<Pick<OperationResult, 'state' | 'items'> | void>,
  schedule?: (callback: () => void, ms: number) => () => void,
) {
  const tree = zotero.ItemTreeManager;
  const menus = zotero.MenuManager;
  zotero.ftl.addResourceIds([locale]);
  const localize = (id: string, args?: Record<string, number>) => zotero.ftl.formatValueSync(id, args);
  const logFailure = (error: unknown) => {
    const detail = error as { message?: unknown; stack?: unknown; cause?: unknown } | null;
    const message = typeof detail?.message === 'string' ? detail.message : String(error);
    const stack = typeof detail?.stack === 'string' ? detail.stack : new Error(message).stack;
    const cause = detail?.cause as { stack?: string } | undefined;
    const causeDetails = cause === undefined ? '' : `\nCaused by ${String(cause)}\n${cause?.stack ?? ''}`;
    zotero.debug?.(`AI Notebook operation failed: ${message}\n${stack}${causeDetails}`, 1);
    zotero.logError?.(error);
    return message.trim().replace(/\s+/g, ' ').slice(0, 160) || 'Error';
  };
  let column: string | false = false;
  let menu: string | false = false;
  let cancelRefresh: (() => void) | undefined;
  const close = () => {
    cancelRefresh?.();
    if (menu) menus.unregisterMenu(menu);
    if (column) tree.unregisterColumn(column);
    zotero.ftl.removeResourceIds([locale]);
  };
  const selected = ({ items }: MenuContext, action: string) =>
    action === 'refresh' && items.length !== 1
      ? []
      : items.filter((item) => !item.deleted && (item.isRegularItem() || item.isNote()));
  try {
    column = tree.registerColumn({
      pluginID,
      dataKey: 'aiNotebookReview',
      label: localize('zmp-notebook-column'),
      dataProvider(item: any) {
        const state = notebook.reviewState(item);
        if (!state) return '';
        const { unreviewed, reviewed, issues } = state;
        return [unreviewed || issues ? 1 : 2, unreviewed, reviewed, issues].join('|');
      },
      renderCell(
        _index: number,
        data: string,
        column: { className: string },
        _first: boolean,
        doc: Document,
      ) {
        const cell = doc.createElement('span');
        cell.className = 'cell ' + column.className;
        if (data) {
          const [state, unreviewed, reviewed, issues] = data.split('|').map(Number);
          const label = localize('zmp-notebook-review-counts', {
            unreviewed: unreviewed!,
            reviewed: reviewed!,
            issues: issues!,
          });
          if (label) {
            cell.title = label;
            cell.setAttribute('aria-label', label);
          }
          cell.textContent = '●';
          cell.style.color = state === 1 ? '#bb8500' : '#238442';
        }
        return cell;
      },
    });
    menu = menus.registerMenu({
      pluginID,
      menuID: 'ai-notebook-review',
      target: 'main/library/item',
      menus: ['refresh', 'mark-reviewed'].map((action) => ({
        menuType: 'menuitem',
        onShowing(_event: Event, context: MenuContext) {
          const items = selected(context, action);
          context.menuElem.setAttribute('label', localize('zmp-notebook-' + action));
          context.setVisible(items.some((item) => item.isRegularItem() || !!notebook.reviewState(item)));
          context.setEnabled(
            action === 'refresh' ||
              items.some((item) => notebook.reviewState(item)?.issues === 0 && item.isEditable()),
          );
        },
        async onCommand(_event: Event, context: MenuContext) {
          const items = selected(context, action);
          if (!items.length) return;
          const window = zotero.getMainWindow?.() ?? context.menuElem?.ownerDocument.defaultView;
          const message = (outcome: string, detail = '') =>
            localize('zmp-notebook-outcome-' + outcome) + detail;
          const seen = new Set<string>();
          const refreshedAfterWrite: any[] = [];
          const review = async (item: any) => {
            try {
              const target = await notebook.refreshReview(item);
              if (!target) return message('missing');
              if (notebook.reviewState(item)?.issues) return message('invalid');
              if (action === 'refresh') return message('refreshed');
              const key = target.note.libraryID + ':' + target.note.key;
              if (seen.has(key)) return;
              seen.add(key);
              const result = await markReviewed(target.parent, target.note);
              if (result && result.state !== 'committed')
                throw new BridgeError(result.items[0]?.failureCode ?? 'NATIVE_FAILED');
              refreshedAfterWrite.push(item);
              return message(result ? 'marked' : 'already-reviewed');
            } catch (error) {
              const reason = error instanceof BridgeError ? error.code : undefined;
              switch (reason) {
                case 'BUSY':
                  return message('busy');
                case 'STATE_CHANGED':
                  return message('changed');
                case 'NOTEBOOK_CONFLICT':
                  return message('conflict');
                case 'INVALID_INPUT':
                  return message('invalid');
                case 'FORBIDDEN':
                  return message('forbidden');
                default: {
                  const detail = logFailure(error);
                  return message('failed', '\n\n' + (reason ?? detail));
                }
              }
            }
          };
          const outcomes = new Map<string, number>();
          for (const item of items) {
            const outcome = await review(item);
            if (outcome) outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
          }
          if (outcomes.size)
            window?.alert(
              [...outcomes]
                .map(([outcome, count]) => (count > 1 ? count + ' × ' + outcome : outcome))
                .join('\n'),
            );
          // A later editor change must not replace the reported write outcome.
          for (const item of refreshedAfterWrite) void notebook.refreshReview(item).catch(logFailure);
        },
      })),
    });
    if (!column || !menu) throw new Error('AI Notebook UI registration failed');
  } catch (error) {
    close();
    throw error;
  }
  return {
    close,
    refresh() {
      if (!schedule) tree.refreshColumns();
      else if (!cancelRefresh)
        cancelRefresh = schedule(() => {
          cancelRefresh = undefined;
          tree.refreshColumns();
        }, 50);
    },
  };
}
