"""Backend acceptance against a running release Pardo with a disposable data root.

Start the release EXE with PARDO_DATA_ROOT ending in pardo-control-final-test.
This script refuses to mutate any other data directory.
"""
import base64
import json
import time
import urllib.error
import urllib.request

import pardo_connection
import server


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def run():
    info = pardo_connection.discover()
    require(info is not None and info['ui_state'].get('ready'), '帕朵真实窗口尚未就绪')
    require('pardo-control-final-test' in info['data_dir'].lower(), '拒绝使用正式数据目录做写入验收')
    url = info['url']
    try:
        urllib.request.urlopen(url + '/api/control/state', timeout=2)
        raise AssertionError('控制接口未拒绝无令牌访问')
    except urllib.error.HTTPError as exc:
        require(exc.code == 403, '无令牌访问状态码不正确')

    cmd = lambda payload: pardo_connection.control('/api/control/command', payload)
    require(cmd({'action': 'ui.navigate', 'view': 'kb'})['ok'], '无法导航到知识库')
    inspected = cmd({'action': 'ui.inspect'})['result']
    create = next((item for item in inspected['controls'] if item['tag'] == 'button' and item['label'] == '创建'), None)
    require(create is not None, '无法从当前页面发现新建按钮')
    require(cmd({'action': 'ui.fill', 'selector': '#newArchiveName', 'value': '联调样例库'})['ok'], '无法填写知识库名称')
    time.sleep(1)
    require(pardo_connection.control('/api/control/state')['dirty'], '未保存输入状态没有回报')
    try:
        cmd({'action': 'ui.navigate', 'view': 'chat'})
        raise AssertionError('未保存输入时导航未受保护')
    except urllib.error.HTTPError as exc:
        require(exc.code == 500, '未保存导航拒绝状态码不正确')
    require(cmd({'action': 'ui.click', 'selector': create['selector']})['ok'], '无法点击新建按钮')
    deadline = time.monotonic() + 12
    archive = None
    while time.monotonic() < deadline:
        state = server.pardo('/api/state')
        archive = next((item for item in state['archives'] if item['name'] == '联调样例库'), None)
        if archive:
            break
        time.sleep(.3)
    require(archive is not None, '点击后未创建知识库')
    archive_id = archive['id']
    require(cmd({'action': 'archive.open', 'archive_id': archive_id})['ok'], '新知识库无法在原窗口打开')

    raw = '第一章 试写\n这是一次本机接口联调。'.encode('utf-8')
    attachment = {'name': 'smoke.txt', 'data_url': 'data:text/plain;base64,' + base64.b64encode(raw).decode()}
    imported = server.handle_attachment('导入到联调样例库', attachment)
    require(imported['archive_id'] == archive_id, '文件导入到了错误的知识库')
    require(server.pardo(f'/api/archive/{archive_id}')['documents'], '导入后没有文件')

    project = server.execute({'tool': 'create_project', 'name': '联调小说', 'protagonist_name': '小明'}, 0, 'workspace')
    require(project.get('project_id'), '生成项目创建失败')
    state = pardo_connection.control('/api/control/state')
    require(state['view'] == 'generation' and state['project_id'] == project['project_id'], '生成项目未在原窗口选中')
    inventory = cmd({'action': 'ui.inspect', 'offset': 30})['result']
    require(inventory['offset'] == 30, '控件分页检查失败')
    require(cmd({'action': 'window.hide'})['state']['visible'] is False, '窗口隐藏失败')
    require(cmd({'action': 'window.show'})['state']['visible'] is True, '窗口显示失败')
    require(pardo_connection.control('/api/control/events?after=0')['events'], '没有状态/命令事件')
    print(json.dumps({'ok': True, 'archive_id': archive_id, 'project_id': project['project_id'],
                      'data_dir': info['data_dir'], 'controls': inspected['total']}, ensure_ascii=False))


if __name__ == '__main__':
    run()
