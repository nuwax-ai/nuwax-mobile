/** Classify CI scope without skipping the required workflow/check itself. */
function isDocumentation(file) {
  if (typeof file !== 'string' || !file || file.startsWith('/') || file.includes('..')) return false;
  // 隐私政策 Markdown 是构建资源生成器的输入，不能按普通说明文档跳过。
  if (file.startsWith('docs/legal/')) return false;
  return /^docs\/.*\.md$/i.test(file) || /^(?:AGENTS|CLAUDE|README|CONTRIBUTING|CHANGELOG)\.md$/i.test(file);
}

function classifyFiles(files, incomplete = false) {
  if (incomplete || !Array.isArray(files) || files.length === 0) return { run: true, reason: '变更列表不完整，执行完整检查' };
  for (const file of files) {
    if (!file || !isDocumentation(file.filename)) return { run: true, reason: '包含代码、构建输入或未知路径' };
    if (file.status === 'renamed' && !isDocumentation(file.previous_filename)) return { run: true, reason: '重命名涉及代码或来源未知' };
  }
  return { run: false, reason: '仅修改普通文档' };
}

async function selectCiScope({ github, context }) {
  try {
    const { owner, repo } = context.repo;
    if (context.eventName === 'pull_request') {
      const number = context.payload.pull_request?.number;
      if (!number) return { run: true, reason: '缺少 PR 编号，执行完整检查' };
      const files = await github.paginate(github.rest.pulls.listFiles, { owner, repo, pull_number: number, per_page: 100 });
      return classifyFiles(files, files.length >= 3000);
    }
    if (context.eventName === 'push') {
      const before = context.payload.before, after = context.payload.after;
      if (!before || !after || /^0+$/.test(before) || /^0+$/.test(after)) return { run: true, reason: '新建或删除分支，执行完整检查' };
      const response = await github.rest.repos.compareCommitsWithBasehead({ owner, repo, basehead: `${before}...${after}`, per_page: 100 });
      const data = response.data || {};
      const incomplete = !Array.isArray(data.files) || data.files.length >= 300 || typeof data.total_commits !== 'number' || data.total_commits > 250;
      return classifyFiles(data.files, incomplete);
    }
    return { run: true, reason: '未知事件，执行完整检查' };
  } catch (error) {
    return { run: true, reason: `无法确认变更范围，执行完整检查：${error.message}` };
  }
}

module.exports = { isDocumentation, classifyFiles, selectCiScope };
