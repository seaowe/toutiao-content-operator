# 定时任务配置说明

## Windows 任务计划程序（推荐）

### 方式一：命令行创建（推荐）

```powershell
# 创建每日 03:00 自动执行的定时任务
$action = New-ScheduledTaskAction -Execute "node.exe" -Argument "C:\Users\Administrator\WorkBuddy\Claw\scripts\automation\toutiao_automation.mjs --full"
$trigger = New-ScheduledTaskTrigger -Daily -At 3am
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RunOnlyIfNetworkAvailable
$principal = New-ScheduledTaskPrincipal -UserId "Administrator" -LogonType Interactive -RunLevel Highest

Register-ScheduledTask -TaskName "国鸿头条号自动化运营" -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description "每日凌晨自动执行头条号内容运营全流程"
```

### 方式二：手动创建

1. 打开「任务计划程序」
2. 点击「创建基本任务」
3. 名称：`国鸿头条号自动化运营`
4. 触发器：`每天`，时间 `03:00`
5. 操作：`启动程序`
   - 程序：`node.exe`
   - 参数：`C:\Users\Administrator\WorkBuddy\Claw\scripts\automation\toutiao_automation.mjs --full`
   - 起始目录：`C:\Users\Administrator\WorkBuddy\Claw`
6. 完成

---

## Linux/Mac Cron 任务

```bash
# 编辑 crontab
crontab -e

# 添加以下行（每日 03:00 执行）
0 3 * * * cd /path/to/Claw && node scripts/automation/toutiao_automation.mjs --full >> /tmp/toutiao_automation.log 2>&1
```

---

## 验证任务状态

### Windows
```powershell
# 查看任务列表
Get-ScheduledTask | Where-Object { $_.TaskName -like "*国鸿*" }

# 手动运行测试
Start-ScheduledTask -TaskName "国鸿头条号自动化运营"

# 查看执行历史
Get-ScheduledTaskInfo -TaskName "国鸿头条号自动化运营"
```

### Linux/Mac
```bash
# 查看 cron 日志
grep CRON /var/log/syslog

# 手动运行测试
cd /path/to/Claw && node scripts/automation/toutiao_automation.mjs --full
```

---

## 日志位置

- Windows：`C:\Users\Administrator\WorkBuddy\Claw\outputs\logs\automation\`
- Linux/Mac：`/tmp/toutiao_automation.log`

---

## 注意事项

1. **首次运行**：建议手动执行一次测试，确认无误后再启用定时任务
2. **网络依赖**：热点搜索需要网络，确保任务设置「仅在网络连接时运行」
3. **权限问题**：确保 node.exe 有写入日志目录的权限
4. **熔断机制**：如遇到问题，可创建 `scripts/PAUSE_PUBLISH` 文件暂停发布
