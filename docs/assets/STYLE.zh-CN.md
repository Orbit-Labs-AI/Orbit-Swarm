# 所有图片，一种样式

[English](STYLE.md) | 简体中文

给 README、wiki 或教程添加、修改图片之前，请先看这一页。各项数值不在这里重复：颜色取自 `web/type.css`，标识取自 `web/icons.js`，拼图的尺寸取自 `tools/pictures/plates.mjs`。下面的样例都由这些文件画出，看板改了，重新运行一次，图片也跟着改。

图片展示事物本身：看板的真实窗口，或者一个过程，连同过程中交接的东西。一张图说一句话，这句话就是它的标题。旁边的文字用不上的图，就删掉。

## 颜色与字体

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/style-colors-zh-dark.svg">
  <img src="diagrams/style-colors-zh-light.svg" alt="六种颜色的数值与含义，以及 13 到 30 px 的五种字号。" width="100%">
</picture>

蓝、金、橙、红在每张图里含义相同，标识的形状再说明一次；其余都用墨色。不使用绿色和紫色。字体与看板一致：西文用 Funnel Sans，中文用读者系统自带的字体，命令用 Source Code。最小字号 13 px。

## 线条与标识

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/style-signs-zh-dark.svg">
  <img src="diagrams/style-signs-zh-light.svg" alt="一个任务从左到右经过六个标识：等待前置、可开始、进行中、测试中、合入中、已完成。测试没通过就退回；消息由一方交给另一方；虚线表示没有人在做的时间。" width="100%">
</picture>

通常的路线从左到右走水平线，退回的路线从上方或下方绕过。线条在转弯处是圆角，不穿过文字，也不与别的线交叉，终点正好落在所指的东西上。只有交接东西的地方才画箭头。虚线表示没有人在做的时间。状态用看板上的同一个标识，Agent 画成一颗小行星。底色块只表示地方，例如一台机器、一个分区，不用来归类。

示意图宽 880 px，自带底色，放在任何页面上都能看清。图中写真实的东西：带编号的消息、命令、时间。标题和说明写给看不见图的人。

## 拼图

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/style-plate-zh-dark.svg">
  <img src="diagrams/style-plate-zh-light.svg" alt="三个窗口拼成一个矩形：上面一个宽的，下面两个宽度不同的。拼图宽 960 px，输出 2400 点；四周留 12 px 透明边放阴影，窗口之间相距 16 px，圆角 14 px。" width="100%">
</picture>

一张拼图把同一块看板在同一时刻的几个窗口拼在一起，外沿闭合，底色透明。窗口都是真的：不往里画东西，不缩放，也不裁切。第一个窗口交代位置，其余的可以省去导航，以及旁边已经有的页头。页面在窗口下沿之外还有内容时，最后几行渐隐；如果边沿切断了文字，程序会拒绝这张拼图。窗口周围没有箭头、文字和手绘的设备外框。星空和终端在任何页面上都是深色；除星空外，每张拼图都有浅色和深色两张。每张不超过 500 KB。

## 教程里的步骤

教程在一步之后，给出此刻眼前看到的内容：一个窗口的一部分，用和拼图一样的边框，宽度和网页上相同，字也就一样大。哪一步用哪一部分，写在 `tools/pictures/plates.mjs` 的 `steps` 里。教程跟着 `swarm demo` 走的地方，用的就是它的看板，因为读者正开着它。那个故事的文字写在 `surface/story.en.mjs` 和 `story.zh.mjs` 里。

## 标志

O 从不为图片重画。它始终是 Orbit 品牌的原文件 `web/mark.svg`：香槟金，背景透明，浅底和深底都一样。不放在任何底块上，不改粗细和颜色，不加外框和阴影。[清单](brand/manifest.json)记录了校验值，由测试核对。

## 故事

所有拼图讲的都是同一个星期二，2026 年 12 月 15 日，下午三点十分：一个 Swarm 正在制作一张地图，带每个人从渡轮走到镇上，坐轮椅、没有网络也一样。主管是 pilot，ada、ben、cora 分别负责地图、渡轮时刻和手机应用。两个码头叫湾口和小港。内容全部是虚构的。文字写在 `tools/pictures/harbour.zh.mjs` 和 `harbour.en.mjs` 里，名称相同；发生的事写在 `harbour.mjs` 里。中文拼图从头到尾都是中文。

## 重新生成

```sh
node tools/pictures/take.mjs             # 全部拼图
node tools/pictures/take.mjs zh dark way # 只要其中一张
node tools/pictures/take.mjs social      # 链接预览图 social-en.jpg 和 social-zh.jpg
node tools/pictures/draw.mjs             # 全部示意图
```

第一条命令会在独立的看板上重演这个故事，用 Chrome 给各个窗口拍照，需要一到两分钟。各个步骤的图片会一起重拍，也可以写名称单独重拍。文件名是 `plates/名称-语言-底色.webp`、`steps/名称-语言-底色.webp` 和 `diagrams/名称-语言-底色.svg`，语言写 `en` 或 `zh`，底色写 `light` 或 `dark`。
