"""将 manifest 中的应用查询白名单合并到本地 iOS 宿主。"""

def merge_query_schemes(info, manifest):
    existing = info.get('LSApplicationQueriesSchemes') or []
    requested = manifest.get('app-ios', {}).get('urlschemewhitelist') or []
    if isinstance(requested, str):
        requested = requested.split(',')
    result = list(existing)
    for value in requested:
        scheme = str(value).strip()
        if scheme and scheme not in result:
            result.append(scheme)
    if result:
        info['LSApplicationQueriesSchemes'] = result
