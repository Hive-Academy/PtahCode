import { TestBed } from '@angular/core/testing';

import { ThothViewMemoryService } from './thoth-view-memory.service';

describe('ThothViewMemoryService', () => {
  let service: ThothViewMemoryService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(ThothViewMemoryService);
  });

  it('partitions remembered views by workspace path', () => {
    service.record('/ws-a', 'memory', 'list');
    service.record('/ws-a', 'knowledge', 'library');
    service.record('/ws-b', 'memory', 'timeline');

    expect(service.viewsFor('/ws-a')).toEqual({
      memory: 'list',
      knowledge: 'library',
    });
    expect(service.viewsFor('/ws-b')).toEqual({ memory: 'timeline' });
    expect(service.viewsFor('/ws-c')).toEqual({});
    expect(service.viewsFor(null)).toEqual({});
  });

  it('treats empty string and null as the no-workspace key and clears entries', () => {
    service.record('', 'memory', 'health');
    expect(service.viewsFor(null)).toEqual({ memory: 'health' });

    service.clearWorkspace(null);
    expect(service.viewsFor(null)).toEqual({});
  });

  it('clearTab removes only the specified tab view while preserving sibling tabs', () => {
    service.record('/ws-a', 'memory', 'library');
    service.record('/ws-a', 'knowledge', 'library');

    service.clearTab('/ws-a', 'memory');

    expect(service.viewsFor('/ws-a')).toEqual({ knowledge: 'library' });
  });
});
