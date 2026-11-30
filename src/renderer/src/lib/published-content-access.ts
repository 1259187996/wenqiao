/** Interpret only explicit platform text; publication status is not an access check. */
export function contentAccessHint(status: string | null | undefined): { label: string; detail: string; tone: 'restricted' | 'unknown' } {
  const value = status?.trim() ?? ''
  if (/仅我可见|仅自己可见|私密/.test(value)) {
    return { label: '仅自己可见', detail: '平台标记为非公开内容，其他人可能无法访问；请以平台实际权限为准。', tone: 'restricted' }
  }
  if (/粉丝可见|好友可见|部分可见|指定.*可见|不公开/.test(value)) {
    return { label: '访问范围受限', detail: '平台标记了可见范围，范围外的用户可能无法访问。', tone: 'restricted' }
  }
  if (/已下架|已删除|审核未通过|审核不通过|未通过审核|已屏蔽/.test(value)) {
    return { label: '可能无法访问', detail: '平台状态提示内容不可用或审核未通过，请前往平台核实。', tone: 'restricted' }
  }
  if (/审核中|待审核|草稿/.test(value)) {
    return { label: '尚未确认发布', detail: '当前状态尚不能确认内容已对外发布，请以平台审核结果为准。', tone: 'restricted' }
  }
  return { label: '公开访问未验证', detail: '后台“已发布”不代表所有人可访问；链接可能受权限、登录态或平台限制影响。', tone: 'unknown' }
}
