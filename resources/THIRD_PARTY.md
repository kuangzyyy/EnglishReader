# EnglishReader 离线资源和许可证

应用代码采用 MIT 许可证。应用同目录的 offline 文件夹含独立的只读词典及语音程序。词典各来源继续适用各自的条款。

## 词典

- 中文维基词典贡献者提供原始释义、词性、音标和词形。使用 Kaikki/Wiktextract 2026-11-02 提取的 2026-11-01 转储 English 子集，解析器标记为 19f9a30 和 6f96ddf。本项目筛选并归一化了文本字段，生成可单独再分发的 CC BY-SA 4.0 派生数据。单条释义的页名为原词头，可在中文维基词典的页面历史查看贡献者。保留明确标注英式、美式的 IPA 以及未标注地区的音标。 [维基词典条款](https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use) · [Kaikki 英语提取](https://kaikki.org/zhwiktionary/%E8%8B%B1%E8%AA%9E/index.html) · [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)
- Princeton WordNet 3.0 由 Princeton University 提供英文定义、词性及不规则表。Chinese Open Wordnet 1.4 由 Francis Bond 和 Shan Wang 提供中文同义词。使用 WordNet 3.0 的 synset 编号连接两者。原许可证及版权声明见随附的 Princeton-WordNet.txt 和 Chinese-Open-Wordnet.txt。 [Princeton WordNet](https://wordnet.princeton.edu/license-and-commercial-use) · [Chinese Open Wordnet](https://bond-lab.github.io/cow/) · [OMW 1.4](https://github.com/omwn/omw-data/releases/tag/v1.4)
- CC-CEDICT 贡献者与 MDBG 提供 2026-12-09 数据。本项目在缺少中文义项时使用英文对译的精确反向索引，并将该结果标作 CC-CEDICT 对译，依据 CC BY-SA 4.0 分发这部分派生数据。 [CC-CEDICT 下载与数据许可](https://www.mdbg.net/chinese/dictionary?page=cedict) · [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)
- 英文维基词典贡献者提供的少量补充义项按 CC BY-SA 4.0 分发，原文修订链接在随附的 enwiktionary-addenda.json 内。补充项只保留释义文本。 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)

SQLite 的来源字段保留每条释义的出处。词典使用公开的文本定义。维基词典中的录音、引用的例句、原始 HTML 和模板未纳入派生数据，也没有使用 ECDICT 的第三方汇编字段。处理脚本见随附的 build_dictionary.py。词典资源和输入快照可分别复制及再分发。

## 语音

eSpeak NG 1.52.0（4870adf）由 eSpeak NG 贡献者提供，按 GPL-3.0-or-later 分发。它是由应用启动的独立程序。两个附带音色使用上游的 en-gb 和 en-us 规则、发音字典及共享的合成数据。界面把发音标记为合成语音。没有随附真人录音或外部语音模型。

随安装包提供 eSpeak NG 对应源码归档、编译脚本及上游 COPYING、COPYING.APACHE、COPYING.BSD2 和 COPYING.UCD。本项目用 VS 2022 的 x64 生成器静态链接 C 运行库，关闭 MBROLA、外部音频后端、libsonic 及异步合成。只从同一版本的官方 MSI 提取上述英语规则和通用语音数据。MSI 的 COM/SAPI 安装项及额外语种音色不随应用提供。 [eSpeak NG 版本及源码](https://github.com/espeak-ng/espeak-ng/releases/tag/1.52.0) · [GPL-3.0](https://www.gnu.org/licenses/gpl-3.0.html)

# 阶段 8 新增发音来源

Carnegie Mellon Pronouncing Dictionary 的词条固定在提交 `74790861f652b15e4ac49015a90074ad62a27690`，保留词典原有音素和重音，按音素表转写为美式 IPA，界面标记「CMUdict 转写」。Carnegie Mellon University 1993–2015 的原始许可随包放在 `offline/licenses/cmudict-LICENSE.txt`。 [CMUdict 原始许可](https://github.com/cmusphinx/cmudict/blob/74790861f652b15e4ac49015a90074ad62a27690/LICENSE)

英式词典音标仍取自明确标注的维基词典条目。部分没有原始英式音标的常规拼写由随包 eSpeak NG 生成，保留标签「算法生成」。涉及多个发音的词尽量保留原词典变体。 [eSpeak NG](https://github.com/espeak-ng/espeak-ng)
