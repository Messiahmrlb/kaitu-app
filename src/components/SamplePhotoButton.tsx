/**
 * 土样照片按钮（相机 + 查看框 + 二次确认）——录入框与编辑页土样卡片共用。
 *
 * 交互口径两处保持一致：
 * - 无照片：点按钮直接拍照/选图 → compressPhoto → saveSamplePhoto；
 * - 有照片：点按钮打开大图查看框，删除/重拍都必须二次确认；
 * - 新建未保存的土样在关闭时回滚本次拍摄（安卓硬件返回键也走同一条路径）；
 * - IndexedDB 不可用/压缩失败只回传 warning 提示，绝不抛穿 UI。
 */
import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ChangeEvent } from 'react';
import {
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Typography,
} from '@mui/material';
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

interface Props {
  /** 土样 id（照片的稳定键）；为空时不读写照片 */
  sampleId: string;
  /** 当前土号：生成「工程号_土号.jpg」文件名 */
  soilNumber: string;
  /** 当前记录的工程编号 */
  projectCode: string;
  /** 父级录入框是否打开；土样卡片常驻为 true */
  active?: boolean;
  /** 尚未保存进记录的新土样：关闭时回滚本次拍摄的照片 */
  isNewSample?: boolean;
  /**
   * 隐藏文件输入的 aria-label。录入框沿用历史值，卡片场景用独立值，
   * 避免两个入口同时存在时旧探针选到错误的 input。
   */
  inputAriaLabel?: string;
  /** 照片操作结果提示回传（录入框用内联 Alert，编辑页用 Snackbar） */
  onMessage?: (msg: string, sev: 'success' | 'warning') => void;
}

/** 供父级在「保存成功」时锁定照片，避免关闭录入框时误回滚 */
export interface SamplePhotoButtonHandle {
  markSaved: () => void;
}

/** 有照片时的圆点标记与按钮主体共用同一套主题色，不硬编码色值 */
const photoBadgeSx = {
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
} as const;

const SamplePhotoButton = forwardRef<SamplePhotoButtonHandle, Props>(function SamplePhotoButton(
  {
    sampleId,
    soilNumber,
    projectCode,
    active = true,
    isNewSample = false,
    inputAriaLabel = '拍摄或选择土样照片',
    onMessage,
  },
  ref,
) {
  const [entry, setEntry] = useState<PhotoEntry | null>(null);
  const [photoUrl, setPhotoUrl] = useState('');
  const [viewerOpen, setViewerOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [busy, setBusy] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  /** 本次打开期间是否拍过照（仅新建土样关闭时需要回滚） */
  const takenThisOpen = useRef(false);
  const wasActive = useRef(false);
  /** 打开那一刻的 isNewSample：关闭时父级可能已把 prop 复位 */
  const newOnOpen = useRef(false);
  /** 保存成功路径置 true：关闭时不再按「新建取消」回滚 */
  const persisted = useRef(false);
  /** 首次挂载不清空父级提示，避免编辑页新增卡片时把「土样已删除」提示冲掉 */
  const initialized = useRef(false);

  useImperativeHandle(ref, () => ({
    markSaved: () => {
      persisted.current = true;
    },
  }));

  /** 打开（或切换土样）时读取已关联照片；IndexedDB 不可用只提示，不影响主流程 */
  useEffect(() => {
    if (!active || !sampleId) {
      setEntry(null);
      setViewerOpen(false);
      setConfirmDelete(false);
      setConfirmReplace(false);
      return;
    }
    setEntry(null);
    if (initialized.current) onMessage?.('', 'warning');
    initialized.current = true;
    takenThisOpen.current = false;
    let disposed = false;
    void getSamplePhoto(sampleId)
      .then((found) => {
        if (!disposed) setEntry(found);
      })
      .catch(() => {
        if (!disposed) onMessage?.('当前浏览器无法读取照片', 'warning');
      });
    return () => {
      disposed = true;
    };
    // onMessage 由父级每次渲染重建，放进依赖会导致反复读数；只用 active/id 判定
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, sampleId]);

  /** blob URL 随照片更换而回收，避免重复拍照造成内存泄漏 */
  useEffect(() => {
    if (!entry) {
      setPhotoUrl('');
      return;
    }
    const url = URL.createObjectURL(entry.blob);
    setPhotoUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [entry]);

  /** 关闭时回滚新建土样本次拍的照片：覆盖安卓硬件返回键等不经过「取消按钮」的路径 */
  useEffect(() => {
    if (active) {
      wasActive.current = true;
      newOnOpen.current = isNewSample;
      persisted.current = false;
      return;
    }
    if (!wasActive.current) return;
    wasActive.current = false;
    if (newOnOpen.current && takenThisOpen.current && !persisted.current && sampleId) {
      takenThisOpen.current = false;
      void deleteSamplePhoto(sampleId).catch(() => undefined);
    }
  }, [active, isNewSample, sampleId]);

  /** 相机按钮：无照片直接拍照；有照片打开查看框（避免一点就覆盖） */
  const handleCameraClick = () => {
    if (entry) setViewerOpen(true);
    else fileInputRef.current?.click();
  };

  /** 拍照/选图完成：压缩 → 存库 → 更新本地状态；取消选择（无文件）不报错 */
  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.target;
    const file = input.files?.[0] ?? null;
    input.value = '';
    if (!file) return;
    if (!sampleId) {
      onMessage?.('土样尚未初始化，暂时无法保存照片', 'warning');
      return;
    }
    setBusy(true);
    onMessage?.('', 'warning');
    try {
      const blob = await compressPhoto(file);
      const name = photoFileName(projectCode, soilNumber ?? '');
      await saveSamplePhoto(sampleId, name, blob);
      takenThisOpen.current = true;
      setEntry({ name, blob, createdAt: Date.now() });
      setViewerOpen(false);
      onMessage?.('照片已留档', 'success');
    } catch (e: any) {
      onMessage?.('当前浏览器无法保存照片：' + (e?.message ?? String(e)), 'warning');
    } finally {
      setBusy(false);
    }
  };

  /** 查看框里确认删除：二次确认后才真正删库 */
  const handleDeletePhoto = async () => {
    if (!sampleId) return;
    setBusy(true);
    try {
      await deleteSamplePhoto(sampleId);
      takenThisOpen.current = false;
      setEntry(null);
      setViewerOpen(false);
      setConfirmDelete(false);
      onMessage?.('照片已删除', 'success');
    } catch (e: any) {
      onMessage?.('照片删除失败：' + (e?.message ?? String(e)), 'warning');
      setConfirmDelete(false);
    } finally {
      setBusy(false);
    }
  };

  /** 重新拍照：二次确认后触发文件选择（覆盖当前照片） */
  const handleConfirmReplace = () => {
    setConfirmReplace(false);
    setViewerOpen(false);
    fileInputRef.current?.click();
  };

  return (
    <>
      <Box sx={{ position: 'relative', flexShrink: 0 }}>
        <IconButton
          aria-label="土样照片"
          onClick={handleCameraClick}
          disabled={busy}
          sx={{
            p: 1,
            width: 40,
            height: 40,
            border: '1px solid',
            borderColor: entry ? 'primary.main' : 'divider',
            bgcolor: entry ? 'action.selected' : 'background.paper',
            color: entry ? 'primary.main' : 'text.secondary',
            borderRadius: RADIUS.tile,
          }}
        >
          {busy ? (
            <CircularProgress size={20} color="inherit" />
          ) : (
            <PhotoCameraIcon sx={{ fontSize: 20 }} />
          )}
        </IconButton>
        {entry && <Box aria-hidden="true" sx={photoBadgeSx} />}
      </Box>
      {/* 隐藏的文件输入：手机上 capture=environment 直接调相机，PC 上弹文件选择 */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        aria-label={inputAriaLabel}
        style={{ display: 'none' }}
        onChange={(e) => void handleFileChange(e)}
      />

      {/* 有照片时点相机直接打开查看框：大图 + 文件名 + 删除/重新拍照 */}
      <Dialog open={viewerOpen && active} onClose={() => setViewerOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>土样照片</DialogTitle>
        <DialogContent sx={{ textAlign: 'center' }}>
          {photoUrl ? (
            <Box
              component="img"
              src={photoUrl}
              alt={entry?.name ?? '土样照片'}
              sx={{ maxWidth: '100%', maxHeight: '60vh', objectFit: 'contain', borderRadius: RADIUS.tile }}
            />
          ) : (
            <Typography variant="body2" color="text.secondary">
              照片暂不可用
            </Typography>
          )}
          <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 1 }}>
            {entry?.name ?? ''}
          </Typography>
          <Typography variant="caption" color="text.secondary" display="block">
            照片仅保存在本机浏览器内部，清理浏览器数据会一并丢失。
          </Typography>
        </DialogContent>
        <DialogActions sx={{ flexWrap: 'wrap', gap: 0.5 }}>
          <Button color="error" onClick={() => setConfirmDelete(true)}>
            删除照片
          </Button>
          <Button variant="contained" onClick={() => setConfirmReplace(true)}>
            重新拍照
          </Button>
          <Button onClick={() => setViewerOpen(false)}>关闭</Button>
        </DialogActions>
      </Dialog>

      {/* 删除照片二次确认：避免查看框里一点就没 */}
      <Dialog
        open={confirmDelete && active}
        onClose={() => setConfirmDelete(false)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>删除照片</DialogTitle>
        <DialogContent>确定删除这张留档照片吗？此操作不可撤销。</DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmDelete(false)}>取消</Button>
          <Button color="error" disabled={busy} onClick={() => void handleDeletePhoto()}>
            删除
          </Button>
        </DialogActions>
      </Dialog>

      {/* 再拍覆盖二次确认：一条土样只留一张照片 */}
      <Dialog
        open={confirmReplace && active}
        onClose={() => setConfirmReplace(false)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>重新拍照</DialogTitle>
        <DialogContent>重新拍照会覆盖当前留档照片，确定继续吗？</DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmReplace(false)}>取消</Button>
          <Button variant="contained" onClick={handleConfirmReplace}>
            重新拍照
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
});

export default SamplePhotoButton;
