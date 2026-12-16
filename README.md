# Agy Structure Viewer（原子结构预览）

Antigravity 2.0 侧边栏 3D 原子结构预览伴生插件，零外部依赖（复用 Antigravity 内置 Node.js 与 `sidecar_sdk`），支持在对话旁实时预览晶体与分子结构，并一键调用本机 VESTA。

## 功能特性

- **多格式解析**：支持 VASP `POSCAR` / `CONTCAR` / `*.vasp`（含 `Direct`/`Cartesian`、`Selective dynamics`、正负缩放因子）、`*.xyz` / `*.extxyz`（含多帧轨迹播放与 `Lattice`/`energy` 解析）、`*.cif`。
- **离线 3D 渲染**：球棍 / 空间填充切换、晶胞框与 `a/b/c` 坐标轴、元素标签、`1×1×1` ~ `3×3×1` 超胞扩展、左键旋转 / 滚轮缩放 / `Shift+左键` 平移、点击两原子测距（Å）。
- **对话链接一键预览**：当 Antigravity 以 `--remote-debugging-port=0` 启动时，自动在对话窗口的 `POSCAR`/`CIF`/`XYZ`/`extXYZ` 胶囊旁添加 **`3D`** 按钮（并支持 `Alt+点击`），一键在右侧面板加载渲染。
- **拖拽与粘贴路径**：支持拖入本地文件或直接在面板内 `Ctrl+V` 粘贴路径打开。
- **VESTA 联动**：点击顶部「用 VESTA 打开」直接调用本机 VESTA 打开当前结构。

## 安装方法

将本仓库克隆或解压到 Antigravity 插件目录：

- **Windows (PowerShell)**:
  ```powershell
  git clone https://github.com/charleslee41888-prog/agy-structure-viewer.git "$env:USERPROFILE\.gemini\config\plugins\agy-structure-viewer"
  ```
- **macOS / Linux**:
  ```bash
  git clone https://github.com/charleslee41888-prog/agy-structure-viewer.git ~/.gemini/config/plugins/agy-structure-viewer
  ```

重启 Antigravity 后，在左侧 **Customizations → Installed** 确认已启用「原子结构预览」，从右侧栏 **+ / ⋮ → Extensions → 原子结构预览** 打开即可。

## 自定义 VESTA 与常用扫描目录（可选）

可在 `~/.gemini/antigravity/plugin_data/agy-structure-viewer/config.json` 中配置：

```json
{
  "vestaPath": "D:\\VESTA-win64\\VESTA-win64\\VESTA.exe",
  "roots": [
    "D:\\my_dft_projects"
  ]
}
```
也可通过环境变量 `VESTA_PATH` 指定 VESTA 可执行文件路径。
