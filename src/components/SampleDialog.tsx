import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  Button,
  Stack,
  Box,
  Typography,
  Chip,
  Divider,
  FormControl,
  IconButton,
  ToggleButton,
  ToggleButtonGroup,
  Alert,
  CircularProgress,
} from '@mui/material';
import { SoilSample, RecordMode } from '../types';
import {
  INCLUSIONS,
  SOIL_STATES,
  TEST_ITEMS,
  SHEAR_TEST_KEYS,
  TestColumn,
  soilTypeOptions,
  DISTURBANCE,
  SILTY_SAND,
} from '../constants';
import ChipMultiSelect from './ChipMultiSelect';
import { setDisturbance, disturbedTestConflicts, isPermQuickConflict, isQuickShearBothConflict } from '../utils';
import AddIcon from '@mui/icons-material/Add';
import CheckIcon from '@mui/icons-material/Check';
import CloseIcon from '@mui/icons-material/Close';
import PhotoCameraIcon from '@mui/icons-material/PhotoCamera';
import { RADIUS } from '../theme';
import {
  compressPhoto,
  deleteSamplePhoto,
  getSamplePhoto,
  photoFileName,
  saveSamplePhoto,
  type PhotoEntry,
} from '../photoStore';

/** 从土样卡片信息格点击进入时，需要自动滚动/聚焦的目标字段 */
export type SampleFocusField = 'il' | 'ip' | 'disturbance' | 'siltySand';

interface Props {
  open: boolean;
  /** 当前记录的模式，决定目力鉴别土类选项 */
  mode: RecordMode;
  /** 待编辑的土样；新建时为 null */
  initial: SoilSample | null;
  onSave: (sample: SoilSample) => void;
  onClose: () => void;
  /** 全局自定义/额外试验项目名称列表 */
  customTestItems: string[];
  /** 新增一个自定义试验项目名称（name 可能含空白，组件内部会 trim 去重） */
  onAddCustomTestItem: (name: string) => void;
  /** 删除一个全局自定义试验项目名称 */
  onRemoveCustomTestItem?: (name: string) => void;
  /** 打开时自动滚动并聚焦到该字段（从卡片信息格点击进入时用，避免手机上滑误触其他项） */
  autoFocusField?: SampleFocusField;
  /** 对话框标题：默认「土样录入」，插入场景传「插入土样」 */
  title?: string;
  /** 记录级试验列（固结/剪切两列显示名可覆盖，见 constants.recordTestColumns） */
  testColumns?: TestColumn[];
  /** 工程编号：用于照片文件名「工程号_土号.jpg」；缺省视为空（文件名只留土号） */
  projectCode?: string;
  /** 当前土样是否尚未保存进 records（新建/插入）：取消时要清理本次拍的照片，避免孤儿照片 */
  isNewSample?: boolean;
}

/** 单条土样录入对话框：覆盖全部字段，含仅 App 内显示的 IL / Ip */
export default function SampleDialog({
  open,
  mode,
  initial,
  onSave,
  onClose,
  customTestItems,
  onAddCustomTestItem,
  onRemoveCustomTestItem,
  autoFocusField,
  title = '土样录入',
  testColumns,
  projectCode = '',
  isNewSample = false,
}: Props) {
  const [sample, setSample] = useState<SoilSample>(initial ?? ({} as SoilSample));

  // 试验列：未传时按默认 8 项（向后兼容旧调用）；
  // 显示用 label、存储用 key（固结列显示「回弹压缩」等别名时二者不同）
  const testCols: TestColumn[] = testColumns ?? TEST_ITEMS.map((t) => ({ key: t, label: t }));
  const labelByKey = new Map(testCols.map((c) => [c.key, c.label]));
  const keyByLabel = new Map(testCols.map((c) => [c.label, c.key]));

  // 卡片信息格点击后要定位的 DOM 引用：IL/Ip 是输入框，扰动土/粉砂判定是整组
  const ilRef = useRef<HTMLInputElement>(null);
  const ipRef = useRef<HTMLInputElement>(null);
  const disturbanceRef = useRef<HTMLDivElement>(null);
  const siltySandRef = useRef<HTMLDivElement>(null);

  // 自定义试验项目：内联新增 / 内联删除确认（替代原生 prompt/confirm，保持与批量勾选对话框一致）
  const [newItemName, setNewItemName] = useState('');
  const [adding, setAdding] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  // ---------- 土样照片留档（IndexedDB，一条土样一张） ----------
  const fileInputRef = useRef<HTMLInputElement>(null);
  /** 本次打开期间是否拍过照（仅新建土样取消时需要回滚） */
  const photoTakenThisOpen = useRef(false);
  const wasOpen = useRef(false);
  /** 打开那一刻的 isNewSample：关闭时 App 可能已把 prop 复位，不能用当时的值判断 */
  const newSampleOnOpen = useRef(false);
  const [photoEntry, setPhotoEntry] = useState<PhotoEntry | null>(null);
  const [photoUrl, setPhotoUrl] = useState('');
  const [viewerOpen, setViewerOpen] = useState(false);
  const [confirmDeletePhoto, setConfirmDeletePhoto] = useState(false);
  const [confirmReplacePhoto, setConfirmReplacePhoto] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoMsg, setPhotoMsg] = useState<{ msg: string; sev: 'success' | 'warning' }>({
    msg: '',
    sev: 'warning',
  });

  /** 打开录入框时读取已关联照片；IndexedDB 不可用只提示，不影响录入 */
  useEffect(() => {
    if (!open || !initial?.id) {
      setPhotoEntry(null);
      return;
    }
    setPhotoEntry(null);
    setPhotoMsg({ msg: '', sev: 'warning' });
    photoTakenThisOpen.current = false;
    let disposed = false;
    void getSamplePhoto(initial.id)
      .then((entry) => {
        if (!disposed) setPhotoEntry(entry);
      })
      .catch(() => {
        if (!disposed) setPhotoMsg({ msg: '当前浏览器无法读取照片', sev: 'warning' });
      });
    return () => {
      disposed = true;
    };
    // 只按 id 读取，土号/工程号变化不重读（照片键是 sample.id）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initial?.id]);

  /** blob URL 随照片更换而回收，避免重复拍照造成内存泄漏 */
  useEffect(() => {
    if (!photoEntry) {
      setPhotoUrl('');
      return;
    }
    const url = URL.createObjectURL(photoEntry.blob);
    setPhotoUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [photoEntry]);

  /** 关闭录入框时同时收起照片相关的嵌套对话框 */
  useEffect(() => {
    if (!open) {
      setViewerOpen(false);
      setConfirmDeletePhoto(false);
      setConfirmReplacePhoto(false);
    }
  }, [open]);

  /** 关闭时回滚新建土样本次拍的照片：覆盖安卓硬件返回键等不经过 handleCancel 的路径 */
  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      newSampleOnOpen.current = isNewSample;
      return;
    }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    if (newSampleOnOpen.current && photoTakenThisOpen.current && sample.id) {
      photoTakenThisOpen.current = false;
      void deleteSamplePhoto(sample.id).catch(() => undefined);
    }
  }, [open, isNewSample, sample.id]);

  /** 取消录入：新建土样若本次拍过照，先清理照片再关闭；失败不阻断关闭 */
  const handleCancel = async () => {
    if (isNewSample && photoTakenThisOpen.current && sample.id) {
      photoTakenThisOpen.current = false;
      try {
        await deleteSamplePhoto(sample.id);
      } catch {
        // 照片清理失败不阻断用户关闭录入框
      }
    }
    onClose();
  };

  /** 相机按钮：无照片直接拍照；有照片打开查看框（避免一点就覆盖） */
  const handleCameraClick = () => {
    if (photoEntry) setViewerOpen(true);
    else fileInputRef.current?.click();
  };

  /** 拍照/选图完成：压缩 → 存库 → 更新本地状态；取消选择（无文件）不报错 */
  const handlePhotoChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.target;
    const file = input.files?.[0] ?? null;
    input.value = '';
    if (!file) return;
    if (!sample.id) {
      setPhotoMsg({ msg: '土样尚未初始化，暂时无法保存照片', sev: 'warning' });
      return;
    }
    setPhotoBusy(true);
    setPhotoMsg({ msg: '', sev: 'warning' });
    try {
      const blob = await compressPhoto(file);
      const name = photoFileName(projectCode, sample.soilNumber ?? '');
      await saveSamplePhoto(sample.id, name, blob);
      photoTakenThisOpen.current = true;
      setPhotoEntry({ name, blob, createdAt: Date.now() });
      setViewerOpen(false);
      setPhotoMsg({ msg: '照片已留档', sev: 'success' });
    } catch (e: any) {
      setPhotoMsg({
        msg: '当前浏览器无法保存照片：' + (e?.message ?? String(e)),
        sev: 'warning',
      });
    } finally {
      setPhotoBusy(false);
    }
  };

  /** 查看框里确认删除：二次确认后才真正删库 */
  const handleDeletePhoto = async () => {
    if (!sample.id) return;
    setPhotoBusy(true);
    try {
      await deleteSamplePhoto(sample.id);
      photoTakenThisOpen.current = false;
      setPhotoEntry(null);
      setViewerOpen(false);
      setConfirmDeletePhoto(false);
      setPhotoMsg({ msg: '照片已删除', sev: 'success' });
    } catch (e: any) {
      setPhotoMsg({
        msg: '照片删除失败：' + (e?.message ?? String(e)),
        sev: 'warning',
      });
      setConfirmDeletePhoto(false);
    } finally {
      setPhotoBusy(false);
    }
  };

  /** 重新拍照：二次确认后触发文件选择（覆盖当前照片） */
  const handleConfirmReplace = () => {
    setConfirmReplacePhoto(false);
    setViewerOpen(false);
    fileInputRef.current?.click();
  };

  /** 内联提交新增自定义试验项目（空值则忽略；onAddCustomTestItem 内部已 trim 去重） */
  const submitNewItem = () => {
    const name = newItemName.trim();
    setNewItemName('');
    setAdding(false);
    if (!name) return;
    onAddCustomTestItem(name);
  };

  // 打开时同步初始数据；若指定 autoFocusField，则在渲染后滚到该字段并聚焦
  useEffect(() => {
    if (open) {
      setSample(initial ?? ({} as SoilSample));
      if (autoFocusField) {
        const id = window.setTimeout(() => {
          const isInput = autoFocusField === 'il' || autoFocusField === 'ip';
          const el: HTMLElement | null = isInput
            ? autoFocusField === 'il'
              ? ilRef.current
              : ipRef.current
            : autoFocusField === 'disturbance'
              ? disturbanceRef.current
              : siltySandRef.current;
          if (!el) return;
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          if (isInput) {
            // 输入框聚焦可直接唤起数字键盘
            (el as HTMLInputElement).focus({ preventScroll: true });
          } else {
            // 按钮组：聚焦当前选中项（无选中则第一项），便于继续用键盘/点击调整
            const group = el.querySelector<HTMLElement>('[role="group"]');
            const btn =
              group?.querySelector<HTMLElement>('button[aria-pressed="true"]') ??
              group?.querySelector<HTMLElement>('button');
            btn?.focus({ preventScroll: true });
          }
        }, 80);
        return () => window.clearTimeout(id);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initial]);

  const soilType = soilTypeOptions(mode);

  // 液性指数 IL / 塑性指数 Ip 取值范围校验（超出规定值则提示）
  const ilNum = parseFloat(sample.il ?? '');
  const ilOutOf =
    (sample.il ?? '').trim() !== '' && !Number.isNaN(ilNum) && (ilNum < 0.1 || ilNum > 1.5);
  const ipNum = parseFloat(sample.ip ?? '');
  const ipOutOf =
    (sample.ip ?? '').trim() !== '' && !Number.isNaN(ipNum) && (ipNum < 4.0 || ipNum > 25.0);

  // 扰动土试验项目冲突：扰动土仅适用 物性/颗分，勾选 固结/渗透/剪切/三轴 等即提示
  const disturbedConflicts = disturbedTestConflicts(sample);

  // 剪切 / 渗透判定冲突：与土样卡片、批量勾选对话框共用同一套判定规则
  const permQuickConflict = isPermQuickConflict(sample);
  const shearBothConflict = isQuickShearBothConflict(sample);
  // 提示里点出具体勾了哪几项，便于对照取消（渗透：垂直/水平；剪切：四种归一名任一）
  const selectedPermItems = (sample.testItems ?? []).filter(
    (t) => t === '垂直渗透' || t === '水平渗透',
  );
  const selectedShearItems = (sample.testItems ?? []).filter((t) =>
    SHEAR_TEST_KEYS.includes(t),
  );

  const set = (key: keyof SoilSample, v: string | string[]) =>
    setSample((prev) => ({ ...prev, [key]: v }));

  const handleSave = () => {
    // 保存成功路径：照片随土样落进记录，关闭时不能再按「新建取消」回滚
    photoTakenThisOpen.current = false;
    onSave(sample);
  };

  return (
    <>
    <Dialog open={open} onClose={() => void handleCancel()} fullWidth maxWidth="sm">
      <DialogTitle>{title}</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={0}>
          {/* 土号 + 留档相机：并排且用 flex + minWidth:0，窄屏不会把控件挤出屏外；
              相机触摸目标固定 40×40（含内边距），比默认 size="small" 更适合手机防误触 */}
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
            <TextField
              label="土号"
              fullWidth
              margin="normal"
              value={sample.soilNumber ?? ''}
              onChange={(e) => set('soilNumber', e.target.value)}
              sx={{ flex: 1, minWidth: 0 }}
            />
            <Box sx={{ position: 'relative', flexShrink: 0 }}>
              <IconButton
                aria-label="土样照片"
                onClick={handleCameraClick}
                disabled={photoBusy}
                sx={{
                  p: 1,
                  width: 40,
                  height: 40,
                  border: '1px solid',
                  borderColor: photoEntry ? 'primary.main' : 'divider',
                  bgcolor: photoEntry ? 'action.selected' : 'background.paper',
                  color: photoEntry ? 'primary.main' : 'text.secondary',
                  borderRadius: RADIUS.tile,
                }}
              >
                {photoBusy ? (
                  <CircularProgress size={20} color="inherit" />
                ) : (
                  <PhotoCameraIcon sx={{ fontSize: 20 }} />
                )}
              </IconButton>
              {photoEntry && (
                <Box
                  aria-hidden="true"
                  sx={{
                    position: 'absolute',
                    top: 3,
                    right: 3,
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    bgcolor: 'primary.main',
                    border: '1px solid',
                    borderColor: 'background.paper',
                    pointerEvents: 'none',
                  }}
                />
              )}
            </Box>
            {/* 隐藏的文件输入：手机上 capture=environment 直接调相机，PC 上弹文件选择 */}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              aria-label="拍摄或选择土样照片"
              style={{ display: 'none' }}
              onChange={(e) => void handlePhotoChange(e)}
            />
          </Box>
          {photoMsg.msg && (
            <Alert severity={photoMsg.sev} sx={{ mt: 0.5 }} onClose={() => setPhotoMsg({ msg: '', sev: 'warning' })}>
              {photoMsg.msg}
            </Alert>
          )}
          <TextField
            label="野外记录"
            fullWidth
            margin="normal"
            multiline
            minRows={2}
            value={sample.fieldRecord ?? ''}
            onChange={(e) => set('fieldRecord', e.target.value)}
          />
          <TextField
            label="取样深度"
            fullWidth
            margin="normal"
            value={sample.sampleDepth ?? ''}
            onChange={(e) => set('sampleDepth', e.target.value)}
          />
          <TextField
            label="取样标高"
            fullWidth
            margin="normal"
            value={sample.sampleElevation ?? ''}
            onChange={(e) => set('sampleElevation', e.target.value)}
          />
          <TextField
            label="颜色"
            fullWidth
            margin="normal"
            value={sample.color ?? ''}
            onChange={(e) => set('color', e.target.value)}
          />
          <TextField
            label="气味"
            fullWidth
            margin="normal"
            value={sample.smell ?? ''}
            onChange={(e) => set('smell', e.target.value)}
          />

          <ChipMultiSelect
            label="目力鉴别土类（多选，按所选格式）"
            options={soilType}
            value={sample.soilType ?? []}
            onChange={(v) => set('soilType', v)}
          />
          <ChipMultiSelect
            label="夹杂物（多选）"
            options={INCLUSIONS}
            value={sample.inclusions ?? []}
            onChange={(v) => set('inclusions', v)}
          />
          <ChipMultiSelect
            label="土样情况（多选）"
            options={SOIL_STATES}
            value={sample.soilState ?? []}
            onChange={(v) => set('soilState', v)}
          />
          <TextField
            label="土样情况-备注"
            fullWidth
            margin="normal"
            value={sample.soilStateNote ?? ''}
            onChange={(e) => set('soilStateNote', e.target.value)}
          />
          <ChipMultiSelect
            label="要求实验项目（多选）"
            options={testCols.map((c) => c.label)}
            value={(sample.testItems ?? []).map((k) => labelByKey.get(k) ?? k)}
            onChange={(labels) =>
              set(
                'testItems',
                labels.map((l) => keyByLabel.get(l) ?? l),
              )
            }
          />

          {/* 额外 / 自定义试验项目：勾选写入 sample.otherTestItems，不进 40 列主表，导出到「额外试验项目」工作表 */}
          <Box sx={{ borderTop: '1px dashed', borderColor: 'divider', pt: 2, mt: 1 }}>
            <ChipMultiSelect
              label="额外/自定义试验项目（多选）"
              options={customTestItems}
              value={sample.otherTestItems ?? []}
              onChange={(v) => set('otherTestItems', v)}
            />
            {customTestItems.length > 0 && (
              <Box sx={{ mt: 1, display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                {customTestItems.map((item) =>
                  confirmDelete === item ? (
                    <Box
                      key={item}
                      sx={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 0.25,
                        px: 1,
                        py: 0.5,
                        border: '1px solid',
                        borderColor: 'error.main',
                        borderRadius: '8px',
                      }}
                    >
                      <Typography variant="caption" color="error.main">
                        删除?
                      </Typography>
                      <IconButton
                        size="small"
                        color="error"
                        onClick={() => {
                          onRemoveCustomTestItem?.(item);
                          set('otherTestItems', (sample.otherTestItems ?? []).filter((t) => t !== item));
                          setConfirmDelete(null);
                        }}
                        sx={{ p: 0.25 }}
                        aria-label={`确认删除 ${item}`}
                      >
                        <CheckIcon fontSize="small" />
                      </IconButton>
                      <IconButton
                        size="small"
                        onClick={() => setConfirmDelete(null)}
                        sx={{ p: 0.25 }}
                        aria-label="取消删除"
                      >
                        <CloseIcon fontSize="small" />
                      </IconButton>
                    </Box>
                  ) : (
                    <Chip
                      key={item}
                      size="small"
                      label={item}
                      color="secondary"
                      variant="outlined"
                      onDelete={() => setConfirmDelete(item)}
                    />
                  ),
                )}
              </Box>
            )}
            {customTestItems.length === 0 && (
              <Typography variant="caption" color="text.secondary">
                暂无自定义项，可在下方添加。
              </Typography>
            )}
            {adding ? (
              <Box sx={{ mt: 1, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
                <TextField
                  autoFocus
                  size="small"
                  label="自定义试验项目名称"
                  value={newItemName}
                  onChange={(e) => setNewItemName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') submitNewItem();
                    if (e.key === 'Escape') {
                      setAdding(false);
                      setNewItemName('');
                    }
                  }}
                  sx={{ flex: '1 1 180px', minWidth: 0 }}
                />
                <Button size="small" variant="contained" onClick={submitNewItem}>
                  添加
                </Button>
                <Button
                  size="small"
                  variant="text"
                  onClick={() => {
                    setAdding(false);
                    setNewItemName('');
                  }}
                >
                  取消
                </Button>
              </Box>
            ) : (
              <Button
                size="small"
                variant="outlined"
                startIcon={<AddIcon />}
                sx={{ mt: 1 }}
                onClick={() => setAdding(true)}
              >
                添加自定义试验项目
              </Button>
            )}
          </Box>

          {/* 仅 App 内显示/保存，不写入导出表格 */}
          <Box sx={{ borderTop: '1px dashed', borderColor: 'divider', pt: 2, mt: 1 }}>
            <Typography variant="caption" color="text.secondary">
              以下两项（液性指数 IL / 塑性指数 Ip）仅 App 内显示与本地保存，导出 xlsx 时不写入表格。
            </Typography>
            <TextField
              label="塑性指数 Ip"
              type="number"
              fullWidth
              margin="normal"
              inputRef={ipRef}
              value={sample.ip ?? ''}
              onChange={(e) => set('ip', e.target.value)}
              error={ipOutOf}
              helperText={ipOutOf ? '超出规定值（4.0–25.0）' : '规定范围 4.0–25.0'}
            />
            <TextField
              label="液性指数 IL"
              type="number"
              fullWidth
              margin="normal"
              inputRef={ilRef}
              value={sample.il ?? ''}
              onChange={(e) => set('il', e.target.value)}
              error={ilOutOf}
              helperText={ilOutOf ? '超出规定值（0.10–1.50）' : '规定范围 0.10–1.50'}
            />
          </Box>

          {/* 扰动土 / 粉砂判定：二选一单选（绑定本地 sample 状态） */}
          <Box
            sx={{
              borderTop: '1px dashed',
              borderColor: 'divider',
              pt: 2,
              mt: 1,
              display: 'flex',
              gap: 3,
              flexWrap: 'wrap',
            }}
          >
            <Box ref={disturbanceRef}>
              <FormControl component="fieldset">
                <Typography variant="caption" color="text.secondary">
                  扰动土（原状/扰动）
                </Typography>
                <ToggleButtonGroup
                  exclusive
                  size="small"
                  color="primary"
                  value={sample.disturbance ?? '原状'}
                  onChange={(_e, v: string | null) =>
                    v && setSample((prev) => setDisturbance(prev, v as '原状' | '扰动'))
                  }
                >
                  {DISTURBANCE.map((d) => (
                    <ToggleButton key={d} value={d}>
                      {d}
                    </ToggleButton>
                  ))}
                </ToggleButtonGroup>
              </FormControl>
            </Box>

            <Box ref={siltySandRef}>
              <FormControl component="fieldset">
                <Typography variant="caption" color="text.secondary">
                  粉砂判定（三角形/空心圆/空）
                </Typography>
                <ToggleButtonGroup
                  exclusive
                  size="small"
                  color="primary"
                  value={sample.siltySand ?? 'none'}
                  onChange={(_e, v: string | null) => v && set('siltySand', v)}
                >
                  {SILTY_SAND.map((o) => (
                    <ToggleButton key={o.value} value={o.value}>
                      {o.label}
                    </ToggleButton>
                  ))}
                </ToggleButtonGroup>
              </FormControl>
            </Box>
          </Box>

          {/* 扰动土试验项目冲突提示：扰动土不应做 固结/渗透/剪切/三轴，勾选其一即提示 */}
          {sample.disturbance === '扰动' && disturbedConflicts.length > 0 && (
            <Alert severity="warning" sx={{ mt: 2 }}>
              扰动土不应做以下试验项目：{disturbedConflicts.join('、')}。扰动土仅适用「物性」「颗分」，请取消上述勾选。
            </Alert>
          )}

          {/* 剪切 / 渗透判定冲突提示：实时随勾选变化，规则与土样卡片一致 */}
          {permQuickConflict && (
            <Alert severity="warning" sx={{ mt: 2 }}>
              {`已同时勾选渗透（${selectedPermItems.join('、')}）与剪切（${selectedShearItems.join('、')}）：两者一般不同时做，请取消其中一项。`}
            </Alert>
          )}

          {shearBothConflict && (
            <Alert severity="warning" sx={{ mt: 2 }}>
              已同时勾选「饱固快剪」与「自然快剪」：两种剪切一般不同时做，请取消其中一项。
            </Alert>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={() => void handleCancel()}>取消</Button>
        <Button variant="contained" onClick={handleSave}>
          保存
        </Button>
      </DialogActions>
    </Dialog>

    {/* 有照片时点相机直接打开查看框：大图 + 文件名 + 删除/重新拍照 */}
    <Dialog
      open={viewerOpen && open}
      onClose={() => setViewerOpen(false)}
      maxWidth="sm"
      fullWidth
    >
      <DialogTitle>土样照片</DialogTitle>
      <DialogContent sx={{ textAlign: 'center' }}>
        {photoUrl ? (
          <Box
            component="img"
            src={photoUrl}
            alt={photoEntry?.name ?? '土样照片'}
            sx={{
              maxWidth: '100%',
              maxHeight: '60vh',
              objectFit: 'contain',
              borderRadius: RADIUS.tile,
            }}
          />
        ) : (
          <Typography variant="body2" color="text.secondary">
            照片暂不可用
          </Typography>
        )}
        <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 1 }}>
          {photoEntry?.name ?? ''}
        </Typography>
        <Typography variant="caption" color="text.secondary" display="block">
          照片仅保存在本机浏览器内部，清理浏览器数据会一并丢失。
        </Typography>
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 0.5 }}>
        <Button color="error" onClick={() => setConfirmDeletePhoto(true)}>
          删除照片
        </Button>
        <Button variant="contained" onClick={() => setConfirmReplacePhoto(true)}>
          重新拍照
        </Button>
        <Button onClick={() => setViewerOpen(false)}>关闭</Button>
      </DialogActions>
    </Dialog>

    {/* 删除照片二次确认：避免查看框里一点就没 */}
    <Dialog
      open={confirmDeletePhoto && open}
      onClose={() => setConfirmDeletePhoto(false)}
      maxWidth="xs"
      fullWidth
    >
      <DialogTitle>删除照片</DialogTitle>
      <DialogContent>确定删除这张留档照片吗？此操作不可撤销。</DialogContent>
      <DialogActions>
        <Button onClick={() => setConfirmDeletePhoto(false)}>取消</Button>
        <Button color="error" disabled={photoBusy} onClick={() => void handleDeletePhoto()}>
          删除
        </Button>
      </DialogActions>
    </Dialog>

    {/* 再拍覆盖二次确认：一条土样只留一张照片 */}
    <Dialog
      open={confirmReplacePhoto && open}
      onClose={() => setConfirmReplacePhoto(false)}
      maxWidth="xs"
      fullWidth
    >
      <DialogTitle>重新拍照</DialogTitle>
      <DialogContent>重新拍照会覆盖当前留档照片，确定继续吗？</DialogContent>
      <DialogActions>
        <Button onClick={() => setConfirmReplacePhoto(false)}>取消</Button>
        <Button variant="contained" onClick={handleConfirmReplace}>
          重新拍照
        </Button>
      </DialogActions>
    </Dialog>
    </>
  );
}
