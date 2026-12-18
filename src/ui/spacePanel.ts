export type SpacePanelItem = {
  id?: string;
  name?: string;
  driveType?: string;
};

export type SpacePanelContext = {
  root?: SpacePanelItem | null;
  parent?: SpacePanelItem | null;
  items?: SpacePanelItem[] | null;
};

export type PanelSpace = {id: string; name: string};

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * Returns the project space for a single selected space, folder or file. OpenCloud
 * puts the current space in `root`; a selected space is additionally `items[0]`.
 * Share, mountpoint, personal and public drives never get this panel.
 */
export function panelSpace(context: SpacePanelContext): PanelSpace | null {
  if (!Array.isArray(context.items) || context.items.length !== 1) return null;
  const item = context.items[0];
  if (typeof item !== 'object' || item === null) return null;

  const root = context.root ?? (item.driveType !== undefined ? item : null);
  if (typeof root !== 'object' || root === null || root.driveType !== 'project') return null;
  // Inconsistent contexts must not turn a selected share into a project chat.
  if (item.driveType !== undefined && item.driveType !== 'project') return null;
  if (!nonEmpty(root.id) || !nonEmpty(root.name)) return null;
  return {id: root.id, name: root.name};
}
