// @ts-nocheck — renderMarkdownRuntime is inlined via .toString(); keep inner params untyped.

export function escapeHtml(text: string): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function renderCritiqueCodeMarkdown(text: string): string {
  return renderMarkdownRuntime(text)
}

/** Browser-safe markdown runtime. Keep this function free of TypeScript syntax so .toString() can be inlined. */
export function renderMarkdownRuntime(text) {
  function escape(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
  }

  function fenceToken(index) {
    return '\0FENCE' + index + '\0'
  }

  function slotToken(index) {
    return '\0SLOT' + index + '\0'
  }

  function splitRow(line) {
    var value = String(line).trim()
    if (value.charAt(0) === '|') value = value.slice(1)
    if (value.charAt(value.length - 1) === '|') value = value.slice(0, -1)
    return value.split('|').map(function (cell) { return cell.trim() })
  }

  function isSeparatorRow(line) {
    var cells = splitRow(line)
    if (cells.length < 2) return false
    for (var i = 0; i < cells.length; i += 1) {
      if (!/^:?-{3,}:?$/.test(cells[i])) return false
    }
    return true
  }

  function isTableRow(line) {
    var trimmed = String(line).trim()
    if (!trimmed || trimmed.indexOf('|') < 0) return false
    return splitRow(trimmed).length >= 2
  }

  function isUnorderedItem(line) {
    return /^\s*[-*+]\s+\S/.test(line)
  }

  function isOrderedItem(line) {
    return /^\s*\d+\.\s+\S/.test(line)
  }

  function isSafeHttpUrl(url) {
    var trimmed = String(url).trim()
    return /^https?:\/\//i.test(trimmed) && !/[\s<>]/.test(trimmed)
  }

  function renderInline(raw) {
    var slots = []
    function protect(html) {
      slots.push(html)
      return slotToken(slots.length - 1)
    }
    var value = String(raw)
    value = value.replace(/`([^`]+)`/g, function (_match, code) {
      return protect('<code>' + escape(code) + '</code>')
    })
    value = value.replace(/\$\$([\s\S]+?)\$\$/g, function (_match, math) {
      return protect('<div class="math">' + escape(math) + '</div>')
    })
    value = value.replace(/\$([^$\n]+)\$/g, function (_match, math) {
      return protect('<span class="math">' + escape(math) + '</span>')
    })
    value = value.replace(/\[([^\]]+)\]\(([^)]+)\)/g, function (_match, label, url) {
      if (!isSafeHttpUrl(url)) return '[' + label + '](' + url + ')'
      return protect('<a href="' + escape(url.trim()) + '" rel="noopener noreferrer">' + escape(label) + '</a>')
    })
    value = escape(value)
    value = value.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    value = value.replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, '<em>$1</em>')
    return value.replace(/\0SLOT(\d+)\0/g, function (_match, index) {
      return slots[Number(index)] || ''
    })
  }

  function parseTable(lines, start) {
    if (!isTableRow(lines[start]) || !isSeparatorRow(lines[start + 1] || '')) {
      return { html: '<p>' + renderInline(lines[start] || '') + '</p>', next: start + 1 }
    }
    var header = splitRow(lines[start] || '')
    var index = start + 2
    var body = []
    while (index < lines.length && isTableRow(lines[index] || '') && !isSeparatorRow(lines[index] || '')) {
      body.push(splitRow(lines[index] || ''))
      index += 1
    }
    var thead = '<thead><tr>' + header.map(function (cell) {
      return '<th>' + renderInline(cell) + '</th>'
    }).join('') + '</tr></thead>'
    var tbody = body.length
      ? '<tbody>' + body.map(function (row) {
        return '<tr>' + row.map(function (cell) {
          return '<td>' + renderInline(cell) + '</td>'
        }).join('') + '</tr>'
      }).join('') + '</tbody>'
      : ''
    return { html: '<div class="md-table"><table>' + thead + tbody + '</table></div>', next: index }
  }

  function parseList(lines, start) {
    var ordered = isOrderedItem(lines[start] || '')
    var items = []
    var index = start
    while (index < lines.length) {
      var line = lines[index] || ''
      if (ordered ? !isOrderedItem(line) : !isUnorderedItem(line)) break
      items.push(line.replace(ordered ? /^\s*\d+\.\s+/ : /^\s*[-*+]\s+/, ''))
      index += 1
    }
    var tag = ordered ? 'ol' : 'ul'
    return {
      html: '<' + tag + '>' + items.map(function (item) {
        return '<li>' + renderInline(item) + '</li>'
      }).join('') + '</' + tag + '>',
      next: index,
    }
  }

  function isBlockBoundary(line, lines, index) {
    if (/^\0FENCE\d+\0$/.test(line)) return true
    if (/^#{1,6}[ \t]+\S/.test(line)) return true
    if (/^>\s?/.test(line)) return true
    if (/^(\*\s*){3,}$|^(-\s*){3,}$|^(_\s*){3,}$/.test(line.trim())) return true
    if (isTableRow(line) && isSeparatorRow(lines[index + 1] || '')) return true
    if (isUnorderedItem(line) || isOrderedItem(line)) return true
    return false
  }

  var source = String(text == null ? '' : text).replace(/\r\n/g, '\n')
  var fences = []
  var withFences = source.replace(
    /^```([^\n]*)\n([\s\S]*?)^```[ \t]*$/gm,
    function (_match, lang, code) {
      var language = String(lang).trim().split(/\s+/)[0] || ''
      var body = code.replace(/\n$/, '')
      fences.push(
        '<pre class="md-code" data-lang="' + escape(language) + '"><button type="button" class="copy">Copy</button><code>' + escape(body) + '</code></pre>',
      )
      return fenceToken(fences.length - 1)
    },
  )
  var lines = withFences.split('\n')
  var html = []
  var index = 0
  while (index < lines.length) {
    var line = lines[index] || ''
    if (!line.trim()) {
      index += 1
      continue
    }
    var fence = line.match(/^\0FENCE(\d+)\0$/)
    if (fence) {
      html.push(fences[Number(fence[1])] || '')
      index += 1
      continue
    }
    if (/^(\*\s*){3,}$|^(-\s*){3,}$|^(_\s*){3,}$/.test(line.trim())) {
      html.push('<hr>')
      index += 1
      continue
    }
    var heading = line.match(/^(#{1,6})[ \t]+(.+?)\s*$/)
    if (heading) {
      var level = heading[1].length
      html.push('<h' + level + '>' + renderInline(heading[2] || '') + '</h' + level + '>')
      index += 1
      continue
    }
    if (/^>\s?/.test(line)) {
      var quote = []
      while (index < lines.length && /^>\s?/.test(lines[index] || '')) {
        quote.push((lines[index] || '').replace(/^>\s?/, ''))
        index += 1
      }
      html.push('<blockquote>' + renderInline(quote.join('\n')) + '</blockquote>')
      continue
    }
    if (isTableRow(line) && isSeparatorRow(lines[index + 1] || '')) {
      var table = parseTable(lines, index)
      html.push(table.html)
      index = table.next
      continue
    }
    if (isUnorderedItem(line) || isOrderedItem(line)) {
      var list = parseList(lines, index)
      html.push(list.html)
      index = list.next
      continue
    }
    var paragraph = []
    while (index < lines.length) {
      var current = lines[index] || ''
      if (!current.trim()) break
      if (isBlockBoundary(current, lines, index)) break
      paragraph.push(current)
      index += 1
    }
    var inner = renderInline(paragraph.join('\n'))
    if (/^<div class="math">[\s\S]*<\/div>$/.test(inner)) html.push(inner)
    else html.push('<p>' + inner.replace(/\n/g, '<br>') + '</p>')
  }
  return html.join('\n')
}
