function MediaStart({ engine, templates, lang, t, busy, onSelect }) {
  const captions = {
    title: t('一句标题和一段正文，适合片头或通知。', 'Open with a headline and a short message.'),
    product: t('深色背景配主图，突出一个产品亮点。', 'Spotlight a product photo on a dark canvas.'),
    slideshow: t('每张图片一页，按顺序配上文字。', 'Pair a sequence of images with captions.'),
  };
  return h('section', { className: 'media-start', 'data-tour': 'media-projects' },
    h('div', { className: 'media-start-kicker' }, engine === 'hyperframes' ? 'HTML + GSAP' : 'React · Remotion'),
    h('h2', null, t('选择视频模板', 'Choose a video template')),
    h('p', { className: 'w-muted' }, t('选好模板后填写标题，保存后即可添加素材。随时可以更换模板。', 'Give your video a title, save it and add media. You can switch templates at any time.')),
    h('div', { className: 'media-templates' }, templates.map(template =>
      h('button', {
        type: 'button', key: template.id, disabled: busy, className: 'media-starter',
        'aria-label': template[lang === 'en' ? 'en' : 'zh'],
        'data-template-start': template.id, onClick: () => onSelect(template.id),
      },
        h('span', { className: 'media-cover', 'aria-hidden': 'true' },
          h('span', null, h('small', null, template.id.toUpperCase()),
            h('b', null, template.id === 'product' ? t('微光台灯', 'Glow lamp') : template.id === 'slideshow' ? t('城市漫游', 'City walks') : t('周末放映', 'Movie night'))),
          template.id !== 'title' ? h('i') : null,
          h('em', null, template.id === 'slideshow' ? '1 / 3' : '1 / 1')),
        h('span', { className: 'media-starter-text' },
          h('strong', null, template[lang === 'en' ? 'en' : 'zh'], h('span', { 'aria-hidden': 'true' }, ' ↗')),
          h('span', null, captions[template.id]))))));
}

// Per-view preferences stay in this plugin instance; user files are never changed.
const projectLibraryPreferences = new Map();
function ProjectLibrary({ items, scope = 'projects', language = 'zh', searchText, updatedAt, renderItem, t, searchHint, renderActions }) {
  const saved = projectLibraryPreferences.get(scope);
  const [query, setQuery] = React.useState(saved?.query || '');
  const [order, setOrder] = React.useState(saved?.order || 'updated');
  const controlId = React.useId();
  const useMemoHook = typeof React.useMemo === 'function' ? React.useMemo : (fn => fn());
  const collator = useMemoHook(() => new Intl.Collator(language, { numeric: true, sensitivity: 'base' }), [language]);
  const visible = useMemoHook(() => {
    const normalize = text => String(text ?? '').normalize('NFKC').toLocaleLowerCase(language);
    const words = normalize(query).trim().split(/\s+/).filter(Boolean);
    const timestamp = row => { const value = Date.parse(updatedAt(row)); return Number.isFinite(value) ? value : 0; };
    return items.filter(row => words.every(word => normalize(searchText(row)).includes(word))).sort((a, b) => {
      const tie = collator.compare(String(a.title || ''), String(b.title || '')) || String(a.id).localeCompare(String(b.id));
      return order === 'title' ? tie : (order === 'oldest' ? timestamp(a) - timestamp(b) : timestamp(b) - timestamp(a)) || tie;
    });
  }, [items, query, order, language, collator]);
  function change(nextQuery, nextOrder) {
    projectLibraryPreferences.set(scope, { query: nextQuery, order: nextOrder });
    setQuery(nextQuery); setOrder(nextOrder);
  }
  return h('section', { className: 'project-library', 'aria-label': t('工程查找', 'Find projects') },
    h(W.Styles, { id: 'dsh-project-library-styles', cssText: PROJECT_LIBRARY_CSS }),
    h('search', { className: 'project-library-controls' },
      h('label', { htmlFor: controlId + '-query' }, t('搜索工程', 'Search projects'),
        h(W.Input, { id: controlId + '-query', icon: 'search', type: 'search', value: query, placeholder: searchHint, maxLength: 200, autoCorrect: 'off', autoCapitalize: 'none', spellCheck: false,
          onChange: e => change(e.target.value, order),
          onKeyDown: e => {
            if (e.key !== 'Escape' || !query) return;
            e.stopPropagation();
            if (e.isComposing || e.nativeEvent?.isComposing || e.keyCode === 229 || e.nativeEvent?.keyCode === 229) return;
            e.preventDefault();
            change('', order);
          } })),
      h('label', { htmlFor: controlId + '-order' }, t('排序', 'Sort by'),
        h('select', { id: controlId + '-order', value: order, onChange: e => change(query, e.target.value) },
          h('option', { value: 'updated' }, t('最近更新', 'Recently updated')),
          h('option', { value: 'oldest' }, t('最早更新', 'Oldest updated')),
          h('option', { value: 'title' }, t('标题', 'Title')))),
      query ? h(W.Button, { variant: 'ghost', icon: 'close', onClick: () => change('', order) }, t('清空搜索', 'Clear search')) : null),
    h('p', { className: 'w-muted project-library-count', role: 'status', 'aria-live': 'polite' },
      t('显示 ', 'Showing ') + visible.length + ' / ' + items.length + t(' 个工程', ' projects')),
    renderActions && visible.length ? renderActions(visible, !!query.trim()) : null,
    visible.length ? h('div', { className: 'project-library-list' }, visible.map(renderItem)) : h(W.Empty, { title: t('没有匹配的工程', 'No matching projects'), icon: 'folder' },
      t('换个关键词，或清空搜索查看全部工程。', 'Try another keyword or clear the search to show all projects.')));
}
const PROJECT_LIBRARY_CSS = `.project-library{min-width:0}.project-library-controls{display:flex;gap:12px;align-items:end;flex-wrap:wrap;padding:12px 0}.project-library-controls>label{display:grid;gap:6px;margin:0!important;min-width:0;color:var(--w-muted);font-size:12.5px}.project-library-controls>label:first-child{flex:1 1 240px}.project-library-controls>label:nth-child(2){flex:0 1 180px}.project-library-controls select{width:100%;min-width:0;min-height:34px;font:inherit;color:var(--w-text);background:var(--dsw-alias-bg-base,var(--w-canvas));border:var(--dsh-control-border-width,1px) solid var(--w-border);border-radius:var(--dsw-radius-sm,8px);padding:6px 10px}.project-library-list{display:flex;flex-direction:column;gap:6px}.project-library-count{margin:4px 0 12px;font-size:12px}.project-library-controls :focus-visible{outline:2px solid var(--w-accent);outline-offset:2px}@media(max-width:520px){.project-library-controls>label:first-child{flex-basis:100%}.project-library-controls>label:nth-child(2){flex:1 1 160px}}`;
