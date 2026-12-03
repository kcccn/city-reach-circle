# 中国城市 24 小时驾车可达圈（City Reach Circle）

纯静态、零服务器、60fps WebGL 实时渲染的城市 1 小时驾车等时圈交互地图。

- **在线体验**：https://kcccn.github.io/city-reach-circle/
- **URL 分享参数**：`?city=bj&from=zgc&t=1800&d=60`（支持指定城市、出发地标、出发时刻、驾车时长）

## 已上线城市
- **北京 (`bj`)**：30 个热门地标 × 24 整点（WebGL 连续标量场插值，支持 60fps 24 小时丝滑呼吸与 5–60 分钟实时蔓延）

## 建模与精度说明
- 基于 **OpenStreetMap** 路网与《中国主要城市交通分析报告》分时延时曲线，采用极简 **BPR (`b=4`) + 路网密度场 `ρ(x)` + 自然潮汐 `-∇ρ`** 离线建模（非实时路况）；
- 北京 5 对正交走廊（10 路、140 个典型周三整点实测）综合平均绝对百分比误差 **MAPE = 12.5%**；
- 内部坐标统一为 **WGS-84**，前端显示层采用 16×16 细分网格精确纠偏至高德 **GCJ-02** 底图。

## 版权与署名
- 路网数据：© [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL)
- 底图服务：高德地图 JS API
