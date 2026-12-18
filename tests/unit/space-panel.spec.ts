import {describe, expect, it} from 'vitest';
import {panelSpace} from '../../src/ui/spacePanel';

const project = {id: 'storage$ABC-123', name: 'Project', driveType: 'project'};
const folder = {id: 'storage$ABC-123!folder', name: 'Folder', type: 'folder'};
const file = {id: 'storage$ABC-123!file', name: 'File.txt', type: 'file'};

describe('panelSpace', () => {
  it.each([
    ['the space itself', project],
    ['a folder', folder],
    ['a file', file],
  ])('returns the project space for %s', (_label, item) => {
    expect(panelSpace({root: project, items: [item]})).toEqual({
      id: project.id,
      name: project.name,
    });
  });

  it('accepts the selected project space as root fallback', () => {
    expect(panelSpace({items: [project]})).toEqual({id: project.id, name: project.name});
  });

  it.each(['personal', 'share', 'mountpoint', 'public'])(
    'returns null for a %s drive',
    (driveType) => {
      const root = {...project, driveType};
      expect(panelSpace({root, items: [file]})).toBeNull();
      expect(panelSpace({root: project, items: [{...project, driveType}]})).toBeNull();
    },
  );

  it('returns null for no or multiple selected items', () => {
    expect(panelSpace({root: project, items: []})).toBeNull();
    expect(panelSpace({root: project})).toBeNull();
    expect(panelSpace({root: project, items: [file, folder]})).toBeNull();
  });

  it('returns null for incomplete or inconsistent contexts', () => {
    expect(panelSpace({root: {...project, name: ''}, items: [file]})).toBeNull();
    expect(panelSpace({root: {...project, id: ''}, items: [file]})).toBeNull();
    expect(panelSpace({root: project, items: [null]})).toBeNull();
  });
});
